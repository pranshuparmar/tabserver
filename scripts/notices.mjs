// Writes the notices for everything that the published site contains and did not
// come from this repository. The machine's part comes from the image build.
import { readFile, readdir } from 'node:fs/promises';

const RULE = '='.repeat(78);

export async function notices(root) {
  const read = (path) => readFile(root + path, 'utf8');
  const alpine = (await read('build/notices/alpine.tsv')).trim().split('\n').map((line) => line.split('\t'));

  const witr = (await readdir(root + 'build/notices')).filter((name) => /^witr-.*\.txt$/.test(name)).sort();
  const libraries = [];
  for (const name of ['v86', '@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-serialize', '@fontsource-variable/archivo']) {
    const { version, license, repository } = JSON.parse(await read(`node_modules/${name}/package.json`));
    const url = (repository?.url ?? repository ?? '').replace(/^git\+/, '').replace(/^github:/, 'https://github.com/').replace(/\.git$/, '');
    const text = await read(`node_modules/${name}/LICENSE`).catch(() => null);
    libraries.push({ name, version, license, url, text });
  }

  const sections = [
    `tabserver: notices

The code of this site is under the Apache License 2.0:
https://github.com/pranshuparmar/tabserver

The site also hands out the programs below, unmodified. They run in your browser,
as part of small Linux machines or of the page around it. Each has its own license.
"Recipe" is how Alpine Linux built the package, including its patches. The original
source archives that the recipes name are kept at
https://distfiles.alpinelinux.org/distfiles/`,

    `Inside the machines: packages from Alpine Linux\n\n${alpine.map(([name, version, license, origin, commit]) =>
      `${name} ${version}\n  License: ${license}\n  Recipe:  https://gitlab.alpinelinux.org/alpine/aports/-/tree/${commit}/main/${origin}`).join('\n\n')}`,

    `Inside the machines: other programs

witr ${witr.map((name) => name.slice(5, -4)).join(' and ')}
  License: Apache-2.0, with libraries under the licenses given further down
  Source:  https://github.com/pranshuparmar/witr

SeaBIOS 1.17.0-1, packaged by Debian
  License: LGPL-3.0, with parts under the licenses given further down
  Source:  https://snapshot.debian.org/package/seabios/1.17.0-1/`,

    `In the page\n\n${libraries.map(({ name, version, license, url }) =>
      `${name} ${version}\n  License: ${license}\n  Source:  ${url}`).join('\n\n')}`,

    ...libraries.filter((l) => l.text).map((l) => `License of ${l.name}\n\n${l.text.trim()}`),
    ...await Promise.all(witr.map(async (name) => `Licenses of witr ${name.slice(5, -4)} and its libraries\n\n${(await read('build/notices/' + name)).trim()}`)),
    `Licenses of SeaBIOS\n\n${(await read('build/notices/seabios.txt')).trim()}`,
  ];
  for (const name of ['GPL-2', 'GPL-3', 'LGPL-2.1', 'LGPL-3', 'Apache-2.0']) {
    sections.push(`Full text: ${name}\n\n${(await read(`build/notices/${name}.txt`)).trim()}`);
  }
  return sections.join(`\n\n${RULE}\n\n`) + '\n';
}
