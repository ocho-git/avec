import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { Store } from '../src/store.ts';
import { imageFile } from '../src/image-files.ts';

test('bands and viewport thumbnails use region reads, cached copies bypass cancelled work', async () => {
  const dir=mkdtempSync(join(tmpdir(),'avec-regions-')),store=new Store(dir);
  try {
    const png=await sharp({create:{width:800,height:2600,channels:3,background:'#ff8800'}}).png().toBuffer();
    const stored=await store.putStill(png);
    store.image=()=>{throw Error('Full image reconstruction is forbidden for a crop');};
    const band=await imageFile(store,stored.hash,320,{tile:2});
    const overview=await imageFile(store,stored.hash,160,{top:0,height:1200});
    assert(band);assert(overview);
    const b=await sharp(band).metadata(),o=await sharp(overview).metadata();
    assert.deepEqual([b.width,b.height],[320,221]);
    assert.deepEqual([o.width,o.height],[160,240]);
    const abort=new AbortController();abort.abort();
    assert.equal(await imageFile(store,stored.hash,160,{top:0,height:1200,signal:abort.signal}),overview);
    await assert.rejects(imageFile(store,stored.hash,160,{tile:1,signal:abort.signal}));
    assert.equal(await imageFile(store,stored.hash,160,{tile:99}),undefined);
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
