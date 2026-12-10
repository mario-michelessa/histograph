"""Prepare the Sciences Po release for the local timeline and biography lookup."""

import argparse
import codecs
from collections import defaultdict
import csv
import gzip
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import sqlite3
from struct import Struct
import urllib.request


DATA = Path(__file__).resolve().parents[1] / 'data'
RELEASE = 'https://data.sciencespo.fr/api/access/datafile/4432'
MIRROR = 'https://huggingface.co/datasets/jstet/laouenan-notable-people/resolve/main/cross-verified-database.csv.gz'
CHECKSUM = '59d787341e3dc53ba7e59152899a7b03'
EDITIONS = 'en fr de it es pt sv ja zh ar ru nl pl ko uk fa tr he hi vi id ca fi no da cs hu el ro bg sr bn'.split()
GROUPS = [
    ('Arts & culture', ['Culture-core', 'Culture-periphery']),
    ('Science & discovery', ['Academia', 'Explorer/Inventor/Developer']),
    ('Politics & law', ['Politics', 'Administration/Law']),
    ('Military', ['Military']),
    ('Sports & games', ['Sports/Games']),
    ('Religion', ['Religious']),
    ('Business & work', ['Corporate/Executive/Business (large)', 'Worker/Business (small)']),
    ('Nobility & family', ['Nobility', 'Family']),
    ('Other / unknown', ['Other', 'Missing']),
]
REGION_LABELS = {
    'America': 'Americas', 'Northern America': 'North America', 'Eastern Asia': 'East Asia',
    'SouthEast Asia': 'Southeast Asia', 'South Asia incl. Indian Peninsula': 'South Asia',
    'Western Asia (Middle East Caucasus)': 'Western Asia', 'Oceania Western World': 'Australia & New Zealand',
    'Oceania not Aus Nze': 'Other Oceania',
}
OCCUPATION_IDS = {value: index for index, (_, values) in enumerate(GROUPS) for value in values}
EDITION_BITS = {code + 'wiki': 1 << index for index, code in enumerate(EDITIONS)}
PACK_POINT = Struct('<hBBIHHBBH')
UNDATED = -32768
GEOGRAPHY = {'US': 'United States', 'UK': 'United Kingdom', 'Missing': 'Unknown'}
REACH = ['No edition listed', '1 edition', '2–5 editions', '6–19 editions', '20+ editions']


def category(categories, label):
    return categories.setdefault(label, len(categories))


def geography_label(value):
    return GEOGRAPHY.get(value, value.replace('_', ' ')) or 'Unknown'


def polity_label(row):
    raw = row['string_citizenship_raw_d'].split("'_'", 1)[0].strip("'")
    era = row['area1_of_rattachment']
    if raw and raw != 'No_name_for_citizenship' and raw != row['citizenship_1_b']:
        return geography_label(raw)
    period = re.fullmatch(r'Old_\(before_year_(\d+)_(AD|BC)\)_(.+)', era)
    if period:
        year, epoch, name = period.groups()
        return f'{geography_label(name)} (before {year}{" BCE" if epoch == "BC" else ""})'
    return geography_label(era)


def recover_encoding(error):
    return error.object[error.start:error.end].decode('cp1252', errors='replace'), error.end


def get_source():
    source = DATA / 'cross-verified-database.csv.gz'
    if not source.exists():
        temporary = source.with_suffix('.download')
        for url in (RELEASE, MIRROR):
            try:
                print(f'Downloading {url}', flush=True)
                with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as output:
                    shutil.copyfileobj(response, output, 1024 * 1024)
                verify_source(temporary)
                temporary.replace(source)
                break
            except (OSError, ValueError) as error:
                print(error, flush=True)
        else:
            raise RuntimeError('Could not download the verified data release.')
    return source


def verify_source(path):
    with path.open('rb') as file:
        if hashlib.file_digest(file, 'md5').hexdigest() != CHECKSUM:
            raise ValueError('The archive checksum differs from Sciences Po Dataverse v2.2.')


def year_value(raw):
    if not raw:
        return None
    try:
        year = round(float(raw))
    except (ValueError, OverflowError):
        return None
    return year if -4000 <= year <= 2025 else None


def prepare(source):
    codecs.register_error('source_encoding', recover_encoding)
    targets = {name: DATA / name for name in ('people.sqlite', 'points.bin.gz', 'point-ids.bin.gz', 'locations.bin.gz', 'meta.json')}
    temp = {name: path.with_suffix(path.suffix + '.tmp') for name, path in targets.items()}
    temp['people.sqlite'].unlink(missing_ok=True)
    regions = {'Unknown region': 0}
    continents = {'Unknown continent': 0}
    countries = {'Unknown country': 0}
    polities = {'Unknown polity': 0}
    genders = {'Unknown': 0}
    region_parents = {}
    total = dated = approximate = 0
    first, last = 2025, -4000
    batch = []
    by_year = defaultdict(bytearray)
    ids_by_year = defaultdict(bytearray)
    locations_by_year = defaultdict(bytearray)
    location_pack = Struct('<ffff')

    def coordinate(value, limit):
        try:
            value = float(value)
            return value if math.isfinite(value) and abs(value) <= limit else math.nan
        except ValueError:
            return math.nan

    with sqlite3.connect(temp['people.sqlite']) as db, \
            gzip.open(source, 'rt', encoding='utf-8-sig', errors='source_encoding', newline='') as csv_file:
        db.execute('PRAGMA journal_mode = OFF')
        db.execute('PRAGMA synchronous = OFF')
        db.execute('CREATE TABLE people (qid TEXT, name TEXT, birth INT, approximate INT, birth_min INT, '
                   'birth_max INT, region INT, occupation INT, role TEXT, editions INT, edition_count INT, '
                   'continent INT, country INT, polity INT, gender INT, death INT, wiki_editions TEXT)')
        insert = 'INSERT INTO people VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
        for row in csv.DictReader(csv_file):
            total += 1
            birth = year_value(row['birth'])
            birth_min = year_value(row['birth_min'])
            birth_max = year_value(row['birth_max'])
            inexact = bool(row['approx_birth']) or (birth_min != birth_max)
            if birth is None and birth_min is not None and birth_max is not None:
                estimate = year_value(row['birth_estimation'])
                birth = estimate if estimate is not None and birth_min <= estimate <= birth_max else (birth_min + birth_max) // 2
                inexact = True

            continent_name = row['un_region'].strip() or 'Unknown continent'
            continent = category(continents, REGION_LABELS.get(continent_name, continent_name))
            region_name = row['un_subregion'].strip() or 'Unknown region'
            region = category(regions, REGION_LABELS.get(region_name, region_name))
            region_parents[region] = continent
            country_name = row['citizenship_1_b']
            country = category(countries, geography_label(country_name) if country_name else 'Unknown country')
            polity_name = polity_label(row)
            polity = category(polities, 'Unknown polity' if polity_name == 'Unknown' else polity_name)
            gender = category(genders, row['gender'].strip() or 'Unknown')
            occupation = OCCUPATION_IDS.get(row['level2_main_occ'], len(GROUPS) - 1)
            editions = set(row['list_wikipedia_editions'].split('|')) - {''}
            mask = sum(EDITION_BITS.get(edition, 0) for edition in editions)
            edition_count = len(editions)
            by_year[birth if birth is not None else UNDATED].extend(PACK_POINT.pack(
                birth if birth is not None else UNDATED, region, occupation, mask,
                country, polity, gender, continent, edition_count,
            ))
            ids_by_year[birth if birth is not None else UNDATED].extend(Struct('<I').pack(total))
            locations_by_year[birth if birth is not None else UNDATED].extend(location_pack.pack(
                coordinate(row['bplo1'], 180), coordinate(row['bpla1'], 90),
                coordinate(row['dplo1'], 180), coordinate(row['dpla1'], 90)))
            if birth is not None:
                dated += 1
                approximate += inexact
                first, last = min(first, birth), max(last, birth)
            batch.append((row['wikidata_code'], row['name'].replace('_', ' '), birth, inexact, birth_min,
                          birth_max, region, occupation, row['level3_main_occ'].replace('_', ' '), mask, edition_count,
                          continent, country, polity, gender, year_value(row['death']), row['list_wikipedia_editions']))
            if len(batch) == 10000:
                db.executemany(insert, batch)
                batch.clear()
        db.executemany(insert, batch)
        db.execute('CREATE INDEX birth_idx ON people (birth)')
    db.close()
    if not dated:
        raise ValueError('The input has no usable birth years.')
    offsets = [0]
    with gzip.open(temp['points.bin.gz'], 'wb', compresslevel=4) as points:
        for year in range(first, last + 1):
            bucket = by_year.get(year, b'')
            points.write(bucket)
            offsets.append(offsets[-1] + len(bucket) // PACK_POINT.size)
        points.write(by_year[UNDATED])
    with gzip.open(temp['point-ids.bin.gz'], 'wb', compresslevel=4) as ids:
        for year in range(first, last + 1):
            ids.write(ids_by_year.get(year, b''))
        ids.write(ids_by_year[UNDATED])
    with gzip.open(temp['locations.bin.gz'], 'wb', compresslevel=4) as locations:
        for year in range(first, last + 1):
            locations.write(locations_by_year.get(year, b''))
        locations.write(locations_by_year[UNDATED])
    metadata = {
        'version': 2, 'rows': total, 'dated': dated, 'approximate': approximate,
        'minYear': first, 'maxYear': last, 'yearOffsets': offsets,
        'labels': {'continent': list(continents), 'region': list(regions), 'country': list(countries),
                   'polity': list(polities), 'occupation': [label for label, _ in GROUPS],
                   'gender': list(genders), 'reach': REACH, 'edition': EDITIONS},
        'regionParents': [region_parents.get(code, 0) for code in range(len(regions))],
    }
    temp['meta.json'].write_text(json.dumps(metadata), encoding='utf-8')
    for name, path in targets.items():
        temp[name].replace(path)
    print(f'{total:,} records, {dated:,} with a usable birth year, {approximate:,} approximate.', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, help='Use a local gzip CSV instead of downloading the release.')
    args = parser.parse_args()
    DATA.mkdir(exist_ok=True)
    source = args.source or get_source()
    if not args.source:
        verify_source(source)
    prepare(source)
