"""Small end-to-end fixtures for SQL parsing, identity resolution, and graph exports."""
import csv
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('extract_links', HERE / 'extract_links.py')
pipeline = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pipeline)


def literal(value):
    if value is None:
        return 'NULL'
    if isinstance(value, (int, float)):
        return str(value)
    return "'" + value.replace('\\', '\\\\').replace("'", "\\'").replace('\n', '\\n').replace('\t', '\\t') + "'"


def write_dump(folder, table, columns, rows, compact=False):
    header = f'CREATE TABLE `{table}` (\n' + ',\n'.join(f'  `{c}` text' for c in columns) + '\n);\n'
    tuples = ['(' + ','.join(map(literal, row)) + ')' for row in rows]
    text = header + f'INSERT INTO `{table}` VALUES\n' + (',' if compact else ',\n').join(tuples) + ';\n'
    with gzip.open(folder / f'enwiki-20261201-{table}.sql.gz', 'wt', encoding='utf-8') as output:
        output.write(text)


class GraphExtractionTest(unittest.TestCase):
    def test_resumed_range_download_and_checksum_failure(self):
        payload = bytes(range(256)) * 4096

        class Response(io.BytesIO):
            status = 206

        def request(_url, **headers):
            start, end = map(int, headers['Range'].removeprefix('bytes=').split('-'))
            response = Response(payload[start:end + 1])
            response.headers = {'Content-Range': f'bytes {start}-{end}/{len(payload)}'}
            return response

        with tempfile.TemporaryDirectory(prefix='histograph-download-') as temporary:
            folder = Path(temporary)
            info = {'size': len(payload), 'sha1': hashlib.sha1(payload).hexdigest(), 'url': '/fixture'}
            name = 'test.sql.gz'
            prefix = 12345
            (folder / (name + '.part')).write_bytes(payload[:prefix])
            # A prior interrupted range is also retained and resumed.
            (folder / f'{name}.range-{prefix}-{len(payload)-1}').write_bytes(payload[prefix:prefix+5678])
            with patch.object(pipeline, 'request', request):
                pipeline.download_segmented(folder, name, info)
            self.assertEqual((folder / name).read_bytes(), payload)
            self.assertEqual(json.loads((folder / (name + '.verified.json')).read_text()), info)
            self.assertFalse((folder / (name + '.part')).exists())
            bad = {**info, 'sha1': '0' * 40}
            with patch.object(pipeline, 'request', request), self.assertRaisesRegex(ValueError, 'SHA1 mismatch'):
                pipeline.download_segmented(folder, 'bad.sql.gz', bad)
            self.assertFalse((folder / 'bad.sql.gz').exists())
            self.assertFalse((folder / 'bad.sql.gz.verified.json').exists())

    def test_end_to_end(self):
        with tempfile.TemporaryDirectory(prefix='histograph-links-') as temporary:
            folder = Path(temporary)
            with (folder / 'people.csv').open('w', newline='', encoding='utf-8') as output:
                writer = csv.writer(output)
                writer.writerow(('person_id','qid','name','birth','death','occupation','region','continent','country','polity','original_enwiki'))
                for person, name in enumerate(('Alice','Bob "Buz" Jones','Missing',"Élodie O'Neil, (artist)",'Quiet','Talk only'), 1):
                    writer.writerow((person, f'Q{person}', name, '', '', 0, 0, 0, 0, 0, int(person != 4)))
            (folder / 'person-ids.tsv').write_text(''.join(f'{i}\t{i}\n' for i in range(1,7)))
            props = [(10,'wikibase_item','Q1',None),(20,'wikibase_item','Q2',None),
                     (30,'wikibase_item','Q4',None),(40,'wikibase_item','Q5',None),
                     (50,'wikibase_item','Q6',None),(60,'wikibase_item','Q999',None),
                     (60,'other',"ignore \\ a, b ) ' c",None)]
            write_dump(folder,'page_props',['pp_page','pp_propname','pp_value','pp_sortkey'],props,compact=True)
            # Some page properties are binary blobs rather than valid UTF-8.
            with gzip.open(folder / 'enwiki-20261201-page_props.sql.gz', 'ab') as output:
                output.write(b"INSERT INTO `page_props` VALUES (60,'opaque','\x8b\xff',NULL);\n")
            pages = [(10,0,'Alice',0),(20,0,'Bob',0),(30,0,"Élodie_O'Neil,_(artist)",0),
                     (40,0,'Quiet',0),(50,1,'Talk_only',0),(60,0,'Outside_dataset',0),
                     (101,0,'Alias_A',1),(102,0,'Alias_chain',1),(103,0,'Cycle_A',1),
                     (104,0,'Cycle_B',1),(105,0,'Outside_alias',1),(106,0,'External',1)]
            page_columns = ['page_id','page_namespace','page_title','page_is_redirect','page_is_new','page_random',
                            'page_touched','page_links_updated','page_latest','page_len','page_content_model','page_lang']
            write_dump(folder,'page',page_columns,[(*r,0,0.25,'20261201000000',None,1,100,'wikitext',None) for r in pages])
            redirects = [(101,0,'Alice','',''),(102,0,'Alias_A','','section'),(103,0,'Cycle_B','',''),
                         (104,0,'Cycle_A','',''),(105,0,'Outside_dataset','',''),(106,0,'Alice','fr','')]
            write_dump(folder,'redirect',['rd_from','rd_namespace','rd_title','rd_interwiki','rd_fragment'],redirects)
            targets = [(1,0,'Alice'),(2,0,'Bob'),(3,0,'Alias_A'),(4,0,'Alias_chain'),(5,0,'Cycle_A'),
                       (6,1,'Talk_only'),(7,0,"Élodie_O'Neil,_(artist)"),(8,0,'External'),(9,0,'Outside_dataset')]
            write_dump(folder,'linktarget',['lt_id','lt_namespace','lt_title'],targets)
            links = [(10,0,2),(20,0,1),(20,0,3),(20,0,4),(20,0,2),(10,0,3),(10,0,7),
                     (10,0,5),(10,0,6),(10,0,8),(10,0,9),(999,0,1),(50,1,1)]
            write_dump(folder,'pagelinks',['pl_from','pl_from_namespace','pl_target_id'],links,compact=True)
            dll = HERE / 'link_extractor/bin/Release/net7.0/LinkExtractor.dll'
            for stage in ('props','pages','titles','targets','edges'):
                subprocess.run(['dotnet',str(dll),stage,str(folder),'20261201'],check=True,capture_output=True)
            self.assertEqual(json.loads((folder/'titles.stats.json').read_text())['aliasesToPeople'],2)
            self.assertEqual(json.loads((folder/'edges.stats.json').read_text())['selfLinks'],2)
            self.assertEqual((folder/'raw-edges.tsv').read_text().splitlines(),['1\t2','2\t1','2\t1','2\t1','1\t4'])
            pipeline.export_graph(folder,'20261201',{},'fixture')
            report=json.loads((folder/'graph.json').read_text())
            self.assertEqual(report['total_people'],6)
            self.assertEqual(report['mapped_people'],4)
            self.assertEqual(report['directed_edges'],3)
            self.assertEqual(report['duplicate_redirect_links_removed'],2)
            self.assertEqual(report['mapped_people_without_edges'],1)
            self.assertEqual(report['mapped_but_not_originally_listed_enwiki'],1)
            import duckdb
            db=duckdb.connect()
            self.assertEqual(db.execute('SELECT source_person_id,target_person_id FROM read_parquet(?) ORDER BY 1,2',
                             [str(folder/'edges.parquet')]).fetchall(),[(1,2),(1,4),(2,1)])
            self.assertEqual(db.execute('SELECT enwiki_title FROM read_parquet(?) WHERE person_id=4',
                             [str(folder/'nodes.parquet')]).fetchone()[0],"Élodie_O'Neil,_(artist)")
            self.assertEqual(db.execute('SELECT name FROM read_parquet(?) WHERE person_id=2',
                             [str(folder/'nodes.parquet')]).fetchone()[0],'Bob "Buz" Jones')
            db.close()


if __name__ == '__main__':
    unittest.main()
