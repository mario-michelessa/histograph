import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';

// A checkout includes the published data. UI edits need no access to the raw database.
if (!existsSync('.site-data/dataset/meta.dat') && existsSync('docs/dataset/meta.dat')) {
  mkdirSync('.site-data', {recursive:true});
  cpSync('docs/dataset','.site-data/dataset',{recursive:true});
  writeFileSync('.site-data/.nojekyll','');
}
for (const name of ['meta','continent','bio/offsets']) {
  if (!existsSync('.site-data/dataset/'+name+'.dat')) {
    throw new Error('Missing static data. Restore docs/dataset or run npm run prepare-site after data preparation.');
  }
}
