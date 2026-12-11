import {readFile,writeFile,copyFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {canonical} from '../lib/library.js';
const file='C:/Users/msi/.dsh/dsh-listen/catalog.json';
const backup='E:/ojingjing/backups/dsh-listen-20261207-before-panel/catalog-before-identity-fix.json';
const old=JSON.parse(await readFile(file,'utf8'));
await copyFile(file,backup);
const songs={};
for(const [folder,value] of Object.entries(old.songs)){
  const dir=await realpath(join('C:/Users/msi/.dsh/dsh-singinglab/songs',folder));
  const id=createHash('sha256').update(canonical(dir)).digest('hex').slice(0,24);
  songs[id]={...value,dir};
}
await writeFile(file,JSON.stringify({...old,schemaVersion:2,songs},null,2)+'\n');
console.log('Updated catalog identities:',Object.keys(songs).length);
