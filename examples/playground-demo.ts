import { readFileSync } from 'node:fs';
import { createPlaygroundServer, InteractionRuntime, seedPlaygroundDocument, type PlaygroundAsset } from '../src/index.ts';

const actor = { kind: 'user' as const, id: 'playground-reader', label: 'Lecteur' };

function loadAssets(): Record<string, PlaygroundAsset> {
  const read = (name: string, contentType: string) => ({
    body: readFileSync(new URL(`../playground/${name}`, import.meta.url), 'utf8'),
    contentType,
  });
  return {
    '/': read('index.html', 'text/html; charset=utf-8'),
    '/app.js': read('app.js', 'text/javascript; charset=utf-8'),
    '/style.css': read('style.css', 'text/css; charset=utf-8'),
  };
}

const runtime = InteractionRuntime.create({
  graphId: 'playground-graph',
  title: 'Document playground',
  goal: 'Explore passages without leaving the document',
  actor,
});
const document = seedPlaygroundDocument(runtime, actor);
const playground = createPlaygroundServer({
  runtime,
  documentBranchId: document.branchId,
  documentSurfaceId: document.surfaceId,
  assets: loadAssets(),
  actor,
});
const port = Number(process.env.PORT ?? '8791');
const actual = await playground.listen(port);
console.log(`Playground at http://127.0.0.1:${actual}`);
