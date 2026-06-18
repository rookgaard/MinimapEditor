(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.TibiaMapFormat = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SECTOR_SIZE = 256;
  const TILE_COUNT = SECTOR_SIZE * SECTOR_SIZE;
  const DATA_SIZE = TILE_COUNT * 2;
  const FILE_PATTERN = /^(\d{3})(\d{3})(\d{2})\.map$/i;
  const COMMENT_DECODER = new TextDecoder("windows-1250");
  const WINDOWS_1250_EXTRA = new Map([
    ["Ą", 0xa5], ["ą", 0xb9], ["Ć", 0xc6], ["ć", 0xe6],
    ["Ę", 0xca], ["ę", 0xea], ["Ł", 0xa3], ["ł", 0xb3],
    ["Ń", 0xd1], ["ń", 0xf1], ["Ó", 0xd3], ["ó", 0xf3],
    ["Ś", 0x8c], ["ś", 0x9c], ["Ź", 0x8f], ["ź", 0x9f],
    ["Ż", 0xaf], ["ż", 0xbf]
  ]);

  function parseFilename(name) {
    const match = FILE_PATTERN.exec(name);
    if (!match) {
      return null;
    }

    return {
      sectorX: Number(match[1]),
      sectorY: Number(match[2]),
      z: Number(match[3]),
      name
    };
  }

  function formatFilename(sectorX, sectorY, z) {
    return `${String(sectorX).padStart(3, "0")}${String(sectorY).padStart(3, "0")}${String(z).padStart(2, "0")}.map`;
  }

  function tileIndex(localX, localY) {
    if (
      !Number.isInteger(localX) ||
      !Number.isInteger(localY) ||
      localX < 0 ||
      localX >= SECTOR_SIZE ||
      localY < 0 ||
      localY >= SECTOR_SIZE
    ) {
      throw new RangeError("Local tile coordinates must be integers from 0 to 255.");
    }
    return localX * SECTOR_SIZE + localY;
  }

  function decodeColor(value) {
    const color = Number(value);
    if (!Number.isInteger(color) || color < 0 || color > 255) {
      throw new RangeError("Color index must be an integer from 0 to 255.");
    }
    return {
      r: 51 * Math.floor(color / 36),
      g: 51 * (Math.floor(color / 6) % 6),
      b: 51 * (color % 6)
    };
  }

  function encodeColor(r, g, b) {
    const quantize = (channel) => Math.max(0, Math.min(5, Math.round(Number(channel) / 51)));
    return quantize(r) * 36 + quantize(g) * 6 + quantize(b);
  }

  function colorToHex(value) {
    const { r, g, b } = decodeColor(value);
    return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }

  function decodeComment(bytes) {
    return COMMENT_DECODER.decode(bytes);
  }

  function encodeComment(text) {
    const output = [];
    for (const character of String(text)) {
      const special = WINDOWS_1250_EXTRA.get(character);
      if (special !== undefined) {
        output.push(special);
        continue;
      }
      const code = character.codePointAt(0);
      output.push(code <= 0xff ? code : 0x3f);
    }
    return new Uint8Array(output.slice(0, 99));
  }

  function parseMarkerSection(bytes, z) {
    if (bytes.length < 4) {
      return {
        markerSection: false,
        markers: [],
        markerTrailing: bytes
      };
    }

    try {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = view.getUint32(0, true);
      if (count > 10000) {
        throw new Error("Unreasonable marker count.");
      }

      const markers = [];
      let offset = 4;
      for (let index = 0; index < count; index += 1) {
        if (offset + 14 > bytes.length) {
          throw new Error("Truncated marker record.");
        }
        const x = view.getInt32(offset, true);
        const y = view.getInt32(offset + 4, true);
        const icon = view.getInt32(offset + 8, true);
        const length = view.getUint16(offset + 12, true);
        offset += 14;
        if (offset + length > bytes.length) {
          throw new Error("Truncated marker comment.");
        }
        const commentBytes = bytes.slice(offset, offset + length);
        const label = decodeComment(commentBytes);
        markers.push({
          x,
          y,
          z,
          icon,
          label,
          originalLabel: label,
          commentBytes
        });
        offset += length;
      }

      return {
        markerSection: true,
        markers,
        markerTrailing: bytes.slice(offset)
      };
    } catch {
      return {
        markerSection: false,
        markers: [],
        markerTrailing: bytes
      };
    }
  }

  function parseMap(buffer, metadata) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.byteLength < DATA_SIZE) {
      throw new Error(`Invalid map size: ${bytes.byteLength}; expected at least ${DATA_SIZE} bytes.`);
    }

    const markerData = parseMarkerSection(bytes.slice(DATA_SIZE), metadata.z);
    return {
      ...metadata,
      colors: bytes.slice(0, TILE_COUNT),
      speeds: bytes.slice(TILE_COUNT, DATA_SIZE),
      ...markerData,
      dirty: false
    };
  }

  function serializeMap(sector) {
    if (sector.colors.length !== TILE_COUNT || sector.speeds.length !== TILE_COUNT) {
      throw new Error("A sector must contain exactly 65536 colors and 65536 movement values.");
    }
    const markers = sector.markers || [];
    const markerTrailing = sector.markerTrailing || new Uint8Array();
    const comments = markers.map((marker) => (
      marker.commentBytes && marker.label === marker.originalLabel
        ? marker.commentBytes
        : encodeComment(marker.label)
    ));
    const markerSectionSize = sector.markerSection || markers.length
      ? 4 + markers.length * 14 + comments.reduce((total, comment) => total + comment.length, 0)
      : 0;
    const output = new Uint8Array(DATA_SIZE + markerSectionSize + markerTrailing.length);
    output.set(sector.colors, 0);
    output.set(sector.speeds, TILE_COUNT);
    let offset = DATA_SIZE;
    if (markerSectionSize) {
      const view = new DataView(output.buffer);
      view.setUint32(offset, markers.length, true);
      offset += 4;
      markers.forEach((marker, index) => {
        const comment = comments[index];
        view.setInt32(offset, marker.x, true);
        view.setInt32(offset + 4, marker.y, true);
        view.setInt32(offset + 8, marker.icon, true);
        view.setUint16(offset + 12, comment.length, true);
        offset += 14;
        output.set(comment, offset);
        offset += comment.length;
      });
    }
    output.set(markerTrailing, offset);
    return output;
  }

  function getTile(sector, localX, localY) {
    const index = tileIndex(localX, localY);
    return {
      color: sector.colors[index],
      speed: sector.speeds[index]
    };
  }

  function setTile(sector, localX, localY, changes) {
    const index = tileIndex(localX, localY);
    if (changes.color !== undefined) {
      sector.colors[index] = changes.color;
    }
    if (changes.speed !== undefined) {
      sector.speeds[index] = changes.speed;
    }
    sector.dirty = true;
    return index;
  }

  function worldToSector(x, y, z) {
    const sectorX = Math.floor(x / SECTOR_SIZE);
    const sectorY = Math.floor(y / SECTOR_SIZE);
    return {
      sectorX,
      sectorY,
      z,
      localX: x - sectorX * SECTOR_SIZE,
      localY: y - sectorY * SECTOR_SIZE
    };
  }

  function movementStatus(speed) {
    if (speed === 255) {
      return "blocked";
    }
    if (speed === 250) {
      return "unknown / default";
    }
    return "walkable";
  }

  return Object.freeze({
    SECTOR_SIZE,
    TILE_COUNT,
    DATA_SIZE,
    FILE_PATTERN,
    parseFilename,
    formatFilename,
    tileIndex,
    decodeColor,
    encodeColor,
    colorToHex,
    decodeComment,
    encodeComment,
    parseMap,
    serializeMap,
    getTile,
    setTile,
    worldToSector,
    movementStatus
  });
});
