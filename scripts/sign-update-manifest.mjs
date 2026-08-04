import { readFile, writeFile } from 'node:fs/promises';
import { sign } from 'node:crypto';

function readArgument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const inputPath = readArgument('--input');
const outputPath = readArgument('--output');
const privateKeyPath = readArgument('--private-key');

if (!inputPath || !outputPath || !privateKeyPath) {
  throw new Error('Usage: node sign-update-manifest.mjs --input manifest.json --output stable.json --private-key ed25519-private.pem');
}

const manifest = JSON.parse(await readFile(inputPath, 'utf8'));
if (
  manifest?.schemaVersion !== 1 ||
  manifest?.channel !== 'stable' ||
  typeof manifest?.version !== 'string' ||
  typeof manifest?.publishedAt !== 'string' ||
  typeof manifest?.notes !== 'string' ||
  typeof manifest?.asset?.url !== 'string' ||
  typeof manifest?.asset?.size !== 'number' ||
  !/^[a-f0-9]{64}$/i.test(manifest?.asset?.sha256 ?? '')
) {
  throw new Error('Manifest does not satisfy the stable update schema');
}

const canonical = JSON.stringify({
  asset: {
    sha256: manifest.asset.sha256,
    size: manifest.asset.size,
    url: manifest.asset.url,
  },
  channel: manifest.channel,
  notes: manifest.notes,
  publishedAt: manifest.publishedAt,
  schemaVersion: manifest.schemaVersion,
  version: manifest.version,
});
const privateKey = await readFile(privateKeyPath, 'utf8');
const signed = { ...manifest, signature: sign(null, Buffer.from(canonical), privateKey).toString('base64') };
await writeFile(outputPath, JSON.stringify(signed, null, 2) + '\n', 'utf8');
