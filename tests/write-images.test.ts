// @vitest-environment happy-dom
// hookUploads listens for change on window and swaps a file input's files through File and DataTransfer, which the node environment lacks.
import {afterAll, afterEach, beforeEach, expect, test, vi} from "vitest";
import {hookUploads, UPLOAD_OPTIONS_KEY} from "@/features/write/images";
import type {ImageOptions} from "@/features/write/images";

// toWebp draws with createImageBitmap and OffscreenCanvas, which happy-dom lacks: a bitmap as big as the file, and a canvas that answers whatever convertToBlob is told to.
const createImageBitmap = vi.fn(async (file: Blob) => ({width: file.size, height: 1, close: () => undefined}));
const convertToBlob = vi.fn<(options: ImageEncodeOptions) => Promise<Blob>>();
vi.stubGlobal("createImageBitmap", createImageBitmap);
vi.stubGlobal("OffscreenCanvas", class {
    getContext = () => ({drawImage: () => undefined});
    convertToBlob = convertToBlob;
});
afterAll(() => vi.unstubAllGlobals());
hookUploads();

/** The options as features/write/index.ts publishes them on <html>; none takes them down (both settings off). */
const publish = (options?: ImageOptions): void => {
    if (options) document.documentElement.dataset[UPLOAD_OPTIONS_KEY] = JSON.stringify(options);
    else delete document.documentElement.dataset[UPLOAD_OPTIONS_KEY];
};
const image = (name: string, type: string, size = 16): File => new File([new Uint8Array(size)], name, {type});
const webp = (size = 8): Blob => new Blob([new Uint8Array(size)], {type: "image/webp"});
const uuidName = (ext: string) => expect.stringMatching(new RegExp(`^[0-9a-f-]{36}\\.${ext}$`));

/** The files the page's script sees on a file input's change. The hook stops that event and sends a new one once it has swapped the files, which it then leaves alone. */
const pick = (files: File[]): Promise<File[]> => {
    const input = document.createElement("input");
    input.type = "file";
    document.body.append(input);
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
    return new Promise((resolve) => {
        input.addEventListener("change", () => {
            input.remove();
            resolve(Array.from(input.files ?? []));
        });
        input.dispatchEvent(new Event("change", {bubbles: true}));
    });
};
/** A PNG holding the given chunks (type, data length), each written as length + type + data + CRC after the signature. */
const png = (...chunks: [string, number][]): File => {
    const bytes = new Uint8Array(8 + chunks.reduce((sum, [, size]) => sum + 12 + size, 0));
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bytes.buffer);
    let offset = 8;
    for (const [type, size] of chunks) {
        view.setUint32(offset, size);
        bytes.set(Array.from(type, (char) => char.charCodeAt(0)), offset + 4);
        offset += 12 + size;
    }
    return new File([bytes], "frame.png", {type: "image/png"});
};

beforeEach(() => {
    publish();
    createImageBitmap.mockReset();
    convertToBlob.mockReset().mockResolvedValue(webp());
});
afterEach(() => vi.restoreAllMocks());

test.each([
    ["nothing", undefined],
    ["malformed JSON", "{"],
    ["a missing field", '{"webp":true,"quality":0.8}'],
    ["a wrongly typed field", '{"webp":true,"quality":"high","rename":true}'],
    ["an infinite quality", '{"webp":true,"quality":1e999,"rename":true}']
])("a change is passed on untouched while <html> holds %s", async (_, raw) => {
    if (raw !== undefined) document.documentElement.dataset[UPLOAD_OPTIONS_KEY] = raw;
    const file = image("photo.jpg", "image/jpeg");

    expect((await pick([file]))[0]).toBe(file);
});

test("rename alone gives every image a fresh UUID name, keeping its extension or taking it from the type, and leaves other files alone", async () => {
    publish({webp: false, quality: 1, rename: true});
    const jpg = image("Holiday.JPG", "image/jpeg", 5);
    const mp4 = image("clip.mp4", "video/mp4", 5);
    const [renamed, unnamed, video] = await pick([jpg, image("screenshot", "image/png", 5), mp4]);

    expect(renamed).toMatchObject({name: uuidName("jpg"), type: "image/jpeg", size: 5});
    expect(unnamed).toMatchObject({name: uuidName("png"), type: "image/png"});
    expect(renamed!.name).not.toBe(unnamed!.name);
    expect(video).toBe(mp4);
});

test("WebP alone turns JPEG and PNG into WebP of the set quality, named after the original, and leaves every other file as it is", async () => {
    publish({webp: true, quality: 0.8, rename: false});
    const jpg = image("photo.JPG", "image/jpeg");
    const kept = [image("dance.gif", "image/gif"), image("sticker.webp", "image/webp"), image("clip.avif", "image/avif"), image("notes.txt", "text/plain")];
    const files = await pick([jpg, image("shot", "image/png"), ...kept]);

    expect(createImageBitmap).toHaveBeenCalledTimes(2);
    expect(createImageBitmap).toHaveBeenCalledWith(jpg);
    expect(convertToBlob).toHaveBeenCalledWith({type: "image/webp", quality: 0.8});
    expect(files[0]).toMatchObject({name: "photo.webp", type: "image/webp", size: 8});
    expect(files[1]).toMatchObject({name: "shot.webp", type: "image/webp"});
    kept.forEach((file, index) => expect(files[index + 2]).toBe(file));
});

// [what the PNG holds, its chunks, whether the hook converts it]
const PNGS: [string, [string, number][], boolean][] = [
    ["an acTL chunk before IDAT (animated) and is left as it is", [["acTL", 8], ["IDAT", 8]], false],
    ["no acTL chunk and is converted like any PNG", [["IHDR", 13], ["IDAT", 8]], true],
    ["its acTL chunk after IDAT and is converted", [["IDAT", 8], ["acTL", 8]], true]
];
test.each(PNGS)("a PNG with %s", async (_, chunks, converted) => {
    publish({webp: true, quality: 0.8, rename: false});
    const [result] = await pick([png(...chunks)]);

    expect(result).toMatchObject({type: converted ? "image/webp" : "image/png"});
    expect(createImageBitmap).toHaveBeenCalledTimes(Number(converted));
});

test("the original goes up unless the WebP came out smaller", async () => {
    publish({webp: true, quality: 0.8, rename: false});
    const sameSize = image("same.jpg", "image/jpeg", 8);
    const files = await pick([sameSize, image("smaller.jpg", "image/jpeg", 9)]);

    expect(files[0]).toBe(sameSize);
    expect(files[1]).toMatchObject({name: "smaller.webp", type: "image/webp"});
});

test("an image the canvas made no WebP of (it offered PNG, or decoding failed) goes up as the original", async () => {
    publish({webp: true, quality: 0.8, rename: true});
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    convertToBlob.mockResolvedValueOnce(new Blob(["png"], {type: "image/png"}));
    createImageBitmap.mockRejectedValueOnce(new Error("decode failed"));
    const files = await pick([image("shot.jpg", "image/jpeg"), image("broken.png", "image/png")]);

    expect(files[0]).toMatchObject({name: uuidName("jpg"), type: "image/jpeg"});
    expect(files[1]).toMatchObject({name: uuidName("png"), type: "image/png"});
    expect(console.error).toHaveBeenCalledWith(expect.any(Error));
});

test("with both on, a converted image becomes a UUID WebP and one kept as it is only gets the UUID name", async () => {
    publish({webp: true, quality: 0.5, rename: true});
    const files = await pick([image("photo.jpg", "image/jpeg"), image("dance.gif", "image/gif")]);

    expect(files[0]).toMatchObject({name: uuidName("webp"), type: "image/webp"});
    expect(files[1]).toMatchObject({name: uuidName("gif"), type: "image/gif", size: 16});
});
