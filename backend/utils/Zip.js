const zlib = require("zlib");

// The small part of the ZIP format CampusConnect needs: writing archives (resume bundles and .xlsx files)
// entry by entry, and reading the parts of an uploaded .xlsx.

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

const crc32 = (buffer) => {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
};

const UTF8 = 0x0800;

const dosDateTime = (date) => ({
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    day: ((Math.max(date.getFullYear(), 1980) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
});

/**
 * Yields the archive's bytes. `entries` is any (async) iterable of { name, data, compress }, taken one at a
 * time, so a bundle of hundreds of resumes never sits in memory.
 */
async function* zipStream(entries, now = new Date()) {
    const { time, day } = dosDateTime(now);
    const directory = [];
    let offset = 0;
    for await (const { name, data, compress = true } of entries) {
        const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
        const deflated = compress ? zlib.deflateRawSync(raw) : raw;
        const packed = compress && deflated.length < raw.length;
        const body = packed ? deflated : raw;
        const fileName = Buffer.from(name, "utf8");
        const fields = Buffer.alloc(26);
        fields.writeUInt16LE(20, 0);
        fields.writeUInt16LE(UTF8, 2);
        fields.writeUInt16LE(packed ? 8 : 0, 4);
        fields.writeUInt16LE(time, 6);
        fields.writeUInt16LE(day, 8);
        fields.writeUInt32LE(crc32(raw), 10);
        fields.writeUInt32LE(body.length, 14);
        fields.writeUInt32LE(raw.length, 18);
        fields.writeUInt16LE(fileName.length, 22);
        const signature = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
        directory.push({ fields, fileName, offset });
        yield Buffer.concat([signature, fields, fileName, body]);
        offset += 4 + 26 + fileName.length + body.length;
    }
    let size = 0;
    for (const { fields, fileName, offset: at } of directory) {
        const head = Buffer.alloc(46);
        head.writeUInt32LE(0x02014b50, 0);
        head.writeUInt16LE(20, 4);
        fields.copy(head, 6);
        head.writeUInt32LE(at, 42);
        size += head.length + fileName.length;
        yield Buffer.concat([head, fileName]);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(directory.length, 8);
    end.writeUInt16LE(directory.length, 10);
    end.writeUInt32LE(size, 12);
    end.writeUInt32LE(offset, 16);
    yield end;
}

const zipBuffer = async (entries) => {
    const chunks = [];
    for await (const chunk of zipStream(entries)) chunks.push(chunk);
    return Buffer.concat(chunks);
};

/**
 * Opens an archive held in memory: { names, read(name) }. Reading is bounded (`maxBytes` per file), so a
 * small upload that unpacks to gigabytes is refused. Throws when the file isn't a readable ZIP.
 */
const openZip = (buffer, { maxBytes = 30 * 1024 * 1024 } = {}) => {
    let end = -1;
    for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i -= 1) {
        if (buffer.readUInt32LE(i) === 0x06054b50) {
            end = i;
            break;
        }
    }
    if (end === -1) throw new Error("Not a ZIP file");
    const files = new Map();
    let at = buffer.readUInt32LE(end + 16);
    for (let i = 0; i < buffer.readUInt16LE(end + 10); i += 1) {
        if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error("Damaged ZIP directory");
        const nameLength = buffer.readUInt16LE(at + 28);
        const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
        files.set(name, { encrypted: Boolean(buffer.readUInt16LE(at + 8) & 1), method: buffer.readUInt16LE(at + 10), packed: buffer.readUInt32LE(at + 20), offset: buffer.readUInt32LE(at + 42) });
        at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    }
    const read = (name) => {
        const file = files.get(name);
        if (!file) return null;
        if (file.encrypted) throw new Error("The file is password protected");
        const start = file.offset + 30 + buffer.readUInt16LE(file.offset + 26) + buffer.readUInt16LE(file.offset + 28);
        const body = buffer.subarray(start, start + file.packed);
        if (file.method === 0) return body;
        if (file.method === 8) return zlib.inflateRawSync(body, { maxOutputLength: maxBytes });
        throw new Error("Unsupported compression");
    };
    return { names: [...files.keys()], read };
};

module.exports = { zipStream, zipBuffer, openZip, crc32 };
