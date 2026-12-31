/** Bundle only the combat graph. Keep the calculator external so npm installs one version. */
import { readFile, writeFile } from 'node:fs/promises';
import ts from 'typescript';
import { build } from 'vite';

const { version } = JSON.parse(await readFile('package.json', 'utf8'));

await build({
  configFile: false,
  publicDir: false,
  define: { __SIMULATOR_VERSION__: JSON.stringify(version) },
  plugins: [
    {
      name: 'headless-combat',
      enforce: 'pre',
      // Catalogs require nonempty icon identities. Preserve their keys without resolving the site's image files.
      transform(source, id) {
        if (!id.endsWith('.ts') || !source.includes('@images/')) return;

        return source.replace(/new URL\(['"]@images\/([^'"]+)['"],\s*import\.meta\.url\)\.href/g, (_, key) =>
          JSON.stringify(key)
        );
      },
      // Fail the build if a new profession import ships editor code or artwork.
      generateBundle(_options, bundle) {
        for (const item of Object.values(bundle)) {
          if (item.type === 'asset' || item.code.includes('@images/'))
            throw new Error('Unexpected simulator asset in ' + item.fileName);

          for (const [file, module] of Object.entries(item.modules)) {
            if (
              module.renderedLength &&
              /\/(?:js\/(?:browser|ui)|app|profession-presentation|patches\/authoring)\/|\/presentation\.ts$/.test(
                file.replaceAll('\\', '/')
              )
            )
              throw new Error('Unexpected simulator dependency: ' + file);
          }
        }
      }
    }
  ],
  build: {
    target: 'es2022',
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'index' },
    rolldownOptions: { external: [/^@kadenar\/gw2-build-calculator(?:\/|$)/] }
  }
});

// Only explicitly typed exports form the public contract. Engine declarations stay private.
for (const name of ['index', 'errors']) {
  const fileName = 'src/' + name + '.ts';
  const result = ts.transpileDeclaration(await readFile(fileName, 'utf8'), { fileName, reportDiagnostics: true });

  if (result.diagnostics?.length)
    throw new Error(result.diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));

  await writeFile('dist/' + name + '.d.ts', result.outputText);
}
