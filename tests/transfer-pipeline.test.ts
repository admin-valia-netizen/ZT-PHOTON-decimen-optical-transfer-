import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import QRCode from "qrcode";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { LTDecoder, LTEncoder } from "../shared/fountain.ts";
import { blockLength } from "../shared/frame-capacity.ts";
import {
  MAX_FILE_BYTES,
  fnv1a,
  packFile,
  packFrame,
  parseFrame,
  unpackFile,
  verifyFile,
} from "../shared/protocol.ts";
import { rasterizeQr } from "../shared/qr-raster.ts";
import { packSnippet, snippetText } from "../shared/snippet.ts";

test("dynamic QR frames round-trip with the packaged ZXing WASM at three frame sizes", async () => {
  const wasmBinary = await readFile(new URL(
    "../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm",
    import.meta.url,
  ));
  prepareZXingModule({ overrides: { wasmBinary } });
  const text = "ZT PHOTON · República Dominicana ☀\n";
  const { container } = await packSnippet(text);
  for (const frameSize of [500, 1465, 2953]) {
    const sessionId = frameSize;
    const length = blockLength(frameSize);
    const encoder = new LTEncoder(container, length, sessionId);
    const decoder = new LTDecoder(encoder.k, length, sessionId, container.length);
    const seen = new Set<number>();
    for (const seq of [1, 3, 4, 6]) {
      const packet = packFrame({
        seq, sessionId, k: encoder.k, blockLen: length, totalLen: container.length,
        payloadFnv: fnv1a(container),
      }, encoder.encode(seq));
      const qr = QRCode.create([{ data: packet, mode: "byte" } as unknown as QRCode.QRCodeSegment], {
        errorCorrectionLevel: "L", maskPattern: 4,
      });
      const raster = rasterizeQr(qr.modules.size, qr.modules.data, 4);
      const image = {
        data: new Uint8ClampedArray(raster.pixels.buffer),
        width: raster.size,
        height: raster.size,
      } as ImageData;
      const [decoded] = await readBarcodes(image, { formats: ["QRCode"], maxNumberOfSymbols: 1 });
      assert(decoded?.isValid, `ZXing reads ${frameSize} bytes at sequence ${seq}`);
      const parsed = parseFrame(decoded.bytes);
      assert(parsed);
      assert.deepEqual(decoded.bytes, packet);
      seen.add(parsed.header.seq);
      decoder.addFrame(parsed.header.seq, parsed.block);
    }
    assert.equal(seen.size, 4);
    const recovered = await unpackFile(decoder.assemble()!);
    assert.equal(snippetText(recovered), text);
    assert(await verifyFile(recovered));
  }
});

test("a 64 MB payload survives every block and a file one byte larger is rejected", async () => {
  const storage = new Uint8Array(MAX_FILE_BYTES + 1);
  const source = storage.subarray(0, MAX_FILE_BYTES);
  for (let index = 0; index < source.length; index += 4093) source[index] = index & 0xff;
  await assert.rejects(packFile("archivo.zip", "application/zip", storage), /Files are limited/);
  const { container } = await packFile("Archivo óptico.zip", "application/zip", source);
  const sessionId = 123;
  const length = blockLength(2953);
  const encoder = new LTEncoder(container, length, sessionId);
  const decoder = new LTDecoder(encoder.k, length, sessionId, container.length);
  for (let seq = 0; seq < 3 * encoder.k && !decoder.isComplete; seq++) {
    decoder.addFrame(seq, encoder.encode(seq));
  }
  const assembled = decoder.assemble();
  assert(assembled);
  const recovered = await unpackFile(assembled);
  assert.equal(recovered.name, "Archivo óptico.zip");
  assert.equal(recovered.bytes.length, source.length);
  assert(Buffer.from(recovered.bytes.buffer, recovered.bytes.byteOffset, recovered.bytes.byteLength)
    .equals(Buffer.from(source.buffer, source.byteOffset, source.byteLength)));
  assert(await verifyFile(recovered));
});
