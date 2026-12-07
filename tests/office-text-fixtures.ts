import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { Buffer } from 'node:buffer';

export async function zipFixture(entries: Record<string, string | Uint8Array>) {
  const zip = new ZipWriter(new BlobWriter('application/zip'));
  const options = { useWebWorkers: false };
  for (const [path, data] of Object.entries(entries)) {
    if (typeof data === 'string') await zip.add(path, new TextReader(data), options);
    else await zip.add(path, new Uint8ArrayReader(data), options);
  }
  return Buffer.from(await (await zip.close()).arrayBuffer());
}

const ns = 'http://schemas.openxmlformats.org';
const r = `${ns}/officeDocument/2006/relationships`;
const relationships = (parts: [string, string, string][]) =>
  `<Relationships xmlns="${ns}/package/2006/relationships">${parts.map(([id, type, target]) =>
    `<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"/>`).join('')}</Relationships>`;

export const wordFixture = (text = 'Quarterly &amp; planning') => zipFixture({
  'word/document.xml': `<w:document xmlns:w="${ns}/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t>${text}</w:t></w:r></w:p>
    <w:p><w:r><w:t>Another paragraph</w:t></w:r></w:p>
  </w:body></w:document>`,
});

export const workbookFixture = () => {
  const ss = `${ns}/spreadsheetml/2006/main`;
  return zipFixture({
    'xl/workbook.xml': `<workbook xmlns="${ss}" xmlns:r="${r}"><sheets>
      <sheet name="Summary" r:id="rId2"/><sheet name="Details" r:id="rId1"/>
    </sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'worksheet', '/xl/worksheets/sheet2.xml']]),
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${ss}"><sheetData>
      <row r="1048576"><c r="B1048576" t="b"><v>1</v></c><c r="C1048576"><f>2+3</f><v>5</v></c></row>
    </sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet xmlns="${ss}"><sheetData>
      <row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Quoted "cell"</t></is></c></row>
    </sheetData></worksheet>`,
    'xl/sharedStrings.xml': `<sst xmlns="${ss}"><si><r><t>Planning</t></r><r><t xml:space="preserve">, workbook</t></r></si></sst>`,
  });
};

export const presentationFixture = () => {
  const p = `${ns}/presentationml/2006/main`;
  const slide = (first: string, second: string) => `<p:sld xmlns:p="${p}" xmlns:d="${ns}/drawingml/2006/main">
    <p:cSld><p:spTree><p:sp><p:txBody><d:p><d:r><d:t>${first}</d:t></d:r><d:r><d:t>${second}</d:t></d:r></d:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return zipFixture({
    'ppt/presentation.xml': `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst>
      <p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/>
    </p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relationships([['rId1', 'slide', 'slides/slide1.xml'], ['rId2', 'slide', 'slides/slide10.xml']]),
    'ppt/slides/slide1.xml': slide('Second', ' slide'),
    'ppt/slides/slide10.xml': slide('Planning', ' &amp; slides'),
  });
};

export function msgFixture() {
  // Version-3 compound file: header, directory, mini stream, mini FAT, FAT.
  const size = 512, free = 0xffffffff, end = 0xfffffffe;
  const file = Buffer.alloc(size * 5);
  const [directory, mini, miniFat, fat] = [1, 2, 3, 4].map(sector => file.subarray(sector * size, (sector + 1) * size));
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(file);
  for (const [offset, value] of [[24, 0x3e], [26, 3], [28, 0xfffe], [30, 9], [32, 6]]) file.writeUInt16LE(value, offset);
  for (const [offset, value] of [[44, 1], [56, 4096], [60, 2], [64, 1], [68, end]]) file.writeUInt32LE(value, offset);
  file.fill(0xff, 76, size);
  file.writeUInt32LE(3, 76);
  for (const table of [fat, miniFat]) {
    table.fill(0xff);
    for (const sector of [0, 1, 2]) table.writeUInt32LE(end, sector * 4);
  }
  fat.writeUInt32LE(0xfffffffd, 12);

  const subject = Buffer.from('Planning Outlook\0', 'utf16le');
  const body = Buffer.from('Please read this message.\0', 'utf16le');
  subject.copy(mini, 0);
  body.copy(mini, 64);
  for (const [index, tag, length] of [[0, 0x0037001f, subject.length], [1, 0x1000001f, body.length]]) {
    const offset = 128 + 32 + index * 16;
    mini.writeUInt32LE(tag, offset);
    mini.writeUInt32LE(6, offset + 4);
    mini.writeUInt32LE(length, offset + 8);
  }

  function entry(index: number, name: string, type: number, color: number, sector: number, length: number, left = free, right = free, child = free) {
    const bytes = directory.subarray(index * 128, (index + 1) * 128);
    const nameBytes = Buffer.from(`${name}\0`, 'utf16le');
    nameBytes.copy(bytes);
    bytes.writeUInt16LE(nameBytes.length, 64);
    bytes[66] = type;
    bytes[67] = color;
    for (const [offset, value] of [[68, left], [72, right], [76, child], [116, sector], [120, length]]) bytes.writeUInt32LE(value, offset);
  }
  entry(0, 'Root Entry', 5, 1, 1, 192, free, free, 3);
  entry(1, '__properties_version1.0', 2, 0, 2, 64);
  entry(2, '__substg1.0_0037001F', 2, 0, 0, subject.length);
  entry(3, '__substg1.0_1000001F', 2, 1, 1, body.length, 2, 1);
  return file;
}

export async function documentFixtures() {
  const mimeType = 'application/octet-stream';
  return [
    { name: 'agenda.DOCX', mimeType, buffer: await wordFixture() },
    { name: 'budget.xlsx', mimeType, buffer: await workbookFixture() },
    { name: 'deck.pptx', mimeType, buffer: await presentationFixture() },
    { name: 'mail.msg', mimeType, buffer: msgFixture() },
    { name: 'archive.zip', mimeType, buffer: await zipFixture({ 'notes/seed.txt': 'Planning archive content' }) },
  ];
}
