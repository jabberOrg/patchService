// A minimal zip writer (deflate, no dependencies). Entry times are fixed so
// the same input gives the same zip.
//   zip([{ name: "a/b.txt", data: Buffer }, ...]) -> Buffer
//   unzip(Buffer) -> { "a/b.txt": Buffer, ... }
const zlib = require("zlib");

function crc32(buffer) {
  let crc = ~0;

  for (const byte of buffer) {
    crc ^= byte;

    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }

  return ~crc >>> 0;
}

function zip(items) {
  const parts = [];
  const directory = [];
  let offset = 0;

  for (const { name, data } of items) {
    const nameBytes = Buffer.from(name, "utf8");
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const common = Buffer.alloc(26);

    common.writeUInt16LE(20, 0);          // version needed
    common.writeUInt16LE(0x0800, 2);      // names are UTF-8
    common.writeUInt16LE(8, 4);           // deflate
    common.writeUInt16LE(0, 6);           // time 00:00
    common.writeUInt16LE(0x21, 8);        // date 1980-01-01
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(nameBytes.length, 22);
    common.writeUInt16LE(0, 24);          // no extra field

    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, nameBytes, packed]);
    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);         // version made by
    common.copy(central, 6);
    central.writeUInt32LE(offset, 42);    // comment, disk and attributes stay 0

    directory.push(central, nameBytes);
    parts.push(local);
    offset += local.length;
  }

  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...parts, directoryBytes, end]);
}

// Reads the entries of a zip written by zip() (no data descriptors).
function unzip(buffer) {
  const entries = {};
  let at = 0;

  while (at + 30 <= buffer.length && buffer.readUInt32LE(at) === 0x04034b50) {
    const method = buffer.readUInt16LE(at + 8);
    const packed = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const start = at + 30 + nameLength + buffer.readUInt16LE(at + 28);
    const data = buffer.subarray(start, start + packed);

    entries[buffer.toString("utf8", at + 30, at + 30 + nameLength)] = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
    at = start + packed;
  }

  return entries;
}

module.exports = { zip, unzip, crc32 };
