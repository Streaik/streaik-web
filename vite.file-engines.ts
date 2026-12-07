import { createReadStream, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import type { Plugin } from 'vite';

const requireFromChat = createRequire(new URL('./packages/chat/package.json', import.meta.url));

// Serve the same, versioned engine assets in dev and in the static build. No worker,
// WASM or language data needs to be downloaded from a third-party origin at runtime.
export function fileEngineAssets(): Plugin {
  function installed(name: string) {
    const manifest = requireFromChat.resolve(`${name}/package.json`);
    const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version: string };
    return { root: dirname(manifest), version };
  }

  const pdf = installed('pdfjs-dist');
  const tesseract = installed('tesseract.js');
  const core = installed('tesseract.js-core');
  const eng = installed('@tesseract.js-data/eng');
  const nld = installed('@tesseract.js-data/nld');
  const folder = `file-engines/${[pdf, tesseract, core, eng, nld].map(pkg => pkg.version).join('-')}`;
  const assets = new Map<string, string>();
  function include(name: string, path: string) { assets.set(`${folder}/${name}`, path); }
  include('pdf/pdf.worker.min.mjs', join(pdf.root, 'build', 'pdf.worker.min.mjs'));
  include('pdf/LICENSE', join(pdf.root, 'LICENSE'));
  for (const directory of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const entry of readdirSync(join(pdf.root, directory), { withFileTypes: true })) {
      if (entry.isFile()) include(`pdf/${directory}/${entry.name}`, join(pdf.root, directory, entry.name));
    }
  }
  include('ocr/worker.min.js', join(tesseract.root, 'dist', 'worker.min.js'));
  for (const entry of readdirSync(core.root, { withFileTypes: true })) {
    if (entry.isFile() && /^tesseract-core.*\.wasm(?:\.js)?$/.test(entry.name)) include(`ocr/core/${entry.name}`, join(core.root, entry.name));
  }
  for (const [language, pkg] of Object.entries({ eng, nld })) {
    include(`ocr/lang/${language}.traineddata.gz`, join(pkg.root, '4.0.0_best_int', `${language}.traineddata.gz`));
  }
  for (const [name, pkg] of Object.entries({ tesseract, core, eng, nld })) {
    const license = readdirSync(pkg.root).find(file => /^licen[cs]e(?:\.|$)/i.test(file));
    if (license) include(`ocr/licenses/${name}-${license}`, join(pkg.root, license));
  }

  return {
    name: 'streaik-file-engines',
    config: () => ({ define: { __STREAIK_FILE_ENGINES_PATH__: JSON.stringify(`${folder}/`) } }),
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url ?? '/', 'http://localhost');
        const base = server.config.base;
        const file = pathname.startsWith(base) ? assets.get(pathname.slice(base.length)) : undefined;
        if (!file) return next();
        const extension = extname(file);
        response.setHeader('Content-Type', extension === '.js' || extension === '.mjs' ? 'text/javascript'
          : extension === '.wasm' ? 'application/wasm' : 'application/octet-stream');
        // The .gz is an asset that Tesseract decompresses, not HTTP content encoding.
        if (request.method === 'HEAD') return void response.end();
        createReadStream(file).on('error', error => response.destroy(error)).pipe(response);
      });
    },
    generateBundle() {
      for (const [fileName, path] of assets) this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
    },
  };
}
