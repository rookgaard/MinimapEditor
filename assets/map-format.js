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
  const OTMM_SIGNATURE = 0x4d4d544f;
  const OTMM_VERSION = 1;
  const OTMM_BLOCK_SIZE = 64;
  const OTMM_TILE_BYTES = 3;
  const OTMM_BLOCK_BYTES = OTMM_BLOCK_SIZE * OTMM_BLOCK_SIZE * OTMM_TILE_BYTES;
  const OTMM_FLAG_SEEN = 1;
  const OTMM_FLAG_NOT_PATHABLE = 2;
  const OTMM_FLAG_NOT_WALKABLE = 4;
  const OTMM_FLAG_EMPTY = 8;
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

    const colors = new Uint8Array(bytes.subarray(0, TILE_COUNT));
    const speeds = new Uint8Array(bytes.subarray(TILE_COUNT, DATA_SIZE));
    const markerData = parseMarkerSection(bytes.slice(DATA_SIZE), metadata.z);
    return {
      ...metadata,
      colors,
      speeds,
      otmmFlags: deriveOtmmFlags(colors, speeds),
      otmmColors: deriveOtmmColors(colors, speeds),
      otmmSpeeds: deriveOtmmSpeeds(speeds),
      otmmBlocks: new Set(),
      ...markerData,
      sourceFormat: "map",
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
    const markerSectionSize = 4 + markers.length * 14
      + comments.reduce((total, comment) => total + comment.length, 0);
    const output = new Uint8Array(DATA_SIZE + markerSectionSize + markerTrailing.length);
    output.set(sector.colors, 0);
    output.set(sector.speeds, TILE_COUNT);
    let offset = DATA_SIZE;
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
    const clearInfo = changes.clearInfo === true;
    if (changes.color !== undefined) {
      sector.colors[index] = changes.color;
    }
    if (clearInfo) {
      sector.speeds[index] = 250;
    } else if (changes.speed !== undefined) {
      sector.speeds[index] = changes.speed;
    }
    if (sector.otmmFlags) {
      if (clearInfo || (sector.colors[index] === 0 && sector.speeds[index] === 250 && changes.color === undefined)) {
        sector.otmmFlags[index] = 0;
      } else if (sector.speeds[index] === 255) {
        sector.otmmFlags[index] = OTMM_FLAG_SEEN | OTMM_FLAG_NOT_PATHABLE | OTMM_FLAG_NOT_WALKABLE;
      } else {
        sector.otmmFlags[index] = OTMM_FLAG_SEEN;
      }
    }
    if (sector.otmmColors) {
      if (clearInfo) {
        sector.otmmColors[index] = 255;
      } else if (changes.color !== undefined) {
        sector.otmmColors[index] = changes.color;
      }
    }
    if (sector.otmmSpeeds && (clearInfo || changes.speed !== undefined)) {
      const speed = clearInfo ? 250 : changes.speed;
      sector.otmmSpeeds[index] = speed === 255 || speed === 250
        ? 10
        : Math.max(1, Math.min(255, Math.ceil(speed / 10)));
    }
    if (sector.otmmBlocks) {
      sector.otmmBlocks.add(`${Math.floor(localX / OTMM_BLOCK_SIZE)}:${Math.floor(localY / OTMM_BLOCK_SIZE)}`);
    }
    sector.tileDirty = true;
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

  function parseOtmlMarkers(text) {
    const markers = [];
    let skipped = 0;
    let foundMinimap = false;
    let foundFlags = false;
    let minimapIndent = -1;
    let flagsIndent = -1;
    let markerIndent = -1;
    let positionIndent = -1;
    let current = null;

    function finishMarker() {
      if (!current) {
        return;
      }
      const { x, y, z, icon, label } = current;
      if (
        Number.isInteger(x) && x >= 0 && x <= 65535 &&
        Number.isInteger(y) && y >= 0 && y <= 65535 &&
        Number.isInteger(z) && z >= 0 && z <= 15 &&
        Number.isInteger(icon) && icon >= 0 && icon <= 19
      ) {
        markers.push({ x, y, z, icon: icon <= 13 ? icon : 9, label, otmlIcon: icon, source: "otml" });
      } else {
        skipped += 1;
      }
      current = null;
    }

    for (const line of String(text).replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const match = /^( *)([^:\s][^:]*):(?:[ \t]*(.*))?$/.exec(line);
      if (!match) {
        continue;
      }
      const indent = match[1].length;
      const key = match[2].trim();
      const value = (match[3] || "").trim();

      if (indent === 0) {
        finishMarker();
        minimapIndent = key === "Minimap" ? 0 : -1;
        flagsIndent = -1;
        markerIndent = -1;
        positionIndent = -1;
        foundMinimap ||= key === "Minimap";
      } else if (minimapIndent >= 0 && indent > minimapIndent) {
        if (flagsIndent < 0 || indent <= flagsIndent) {
          finishMarker();
          flagsIndent = key === "flags" ? indent : -1;
          markerIndent = -1;
          positionIndent = -1;
          foundFlags ||= key === "flags";
        } else if (indent > flagsIndent) {
          if (markerIndent < 0 || indent <= markerIndent) {
            finishMarker();
            markerIndent = /^\d+$/.test(key) ? indent : -1;
            positionIndent = -1;
            current = markerIndent >= 0 ? { label: "" } : null;
          } else if (current) {
            if (positionIndent >= 0 && indent > positionIndent) {
              if (["x", "y", "z"].includes(key) && /^\d+$/.test(value)) {
                current[key] = Number(value);
              }
            } else {
              positionIndent = key === "position" ? indent : -1;
              if (key === "icon" && /^\d+$/.test(value)) {
                current.icon = Number(value);
              } else if (key === "description") {
                current.label = value;
              }
            }
          }
        }
      }
    }
    finishMarker();
    if (!foundMinimap || !foundFlags) {
      throw new Error("The OTML file has no Minimap.flags section.");
    }
    return { markers, skipped };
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

  function deriveOtmmFlags(colors, speeds) {
    const flags = new Uint8Array(TILE_COUNT);
    for (let index = 0; index < TILE_COUNT; index += 1) {
      if (colors[index] === 0 && speeds[index] === 250) {
        flags[index] = 0;
      } else if (speeds[index] === 255) {
        flags[index] = OTMM_FLAG_SEEN | OTMM_FLAG_NOT_PATHABLE | OTMM_FLAG_NOT_WALKABLE;
      } else {
        flags[index] = OTMM_FLAG_SEEN;
      }
    }
    return flags;
  }

  function deriveOtmmColors(colors, speeds) {
    const output = new Uint8Array(colors);
    for (let index = 0; index < TILE_COUNT; index += 1) {
      if (colors[index] === 0 && speeds[index] === 250) {
        output[index] = 255;
      }
    }
    return output;
  }

  function deriveOtmmSpeeds(speeds) {
    const output = new Uint8Array(TILE_COUNT);
    for (let index = 0; index < TILE_COUNT; index += 1) {
      output[index] = speeds[index] === 255 || speeds[index] === 250
        ? 10
        : Math.max(1, Math.min(255, Math.ceil(speeds[index] / 10)));
    }
    return output;
  }

  function createEmptySector(sectorX, sectorY, z, metadata = {}) {
    return {
      ...metadata,
      name: formatFilename(sectorX, sectorY, z),
      sectorX,
      sectorY,
      z,
      colors: new Uint8Array(TILE_COUNT),
      speeds: new Uint8Array(TILE_COUNT).fill(250),
      otmmFlags: new Uint8Array(TILE_COUNT),
      otmmColors: new Uint8Array(TILE_COUNT).fill(255),
      otmmSpeeds: new Uint8Array(TILE_COUNT).fill(10),
      otmmBlocks: new Set(),
      markers: [],
      markerSection: false,
      markerTrailing: new Uint8Array(),
      sourceFormat: "otmm",
      dirty: false
    };
  }

  async function transformDeflate(bytes, mode) {
    const Stream = mode === "compress" ? CompressionStream : DecompressionStream;
    if (typeof Stream !== "function") {
      throw new Error(`${mode === "compress" ? "Compression" : "Decompression"}Stream is not supported by this browser.`);
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new Stream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function parseOtmm(buffer, metadata) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 14 || view.getUint32(0, true) !== OTMM_SIGNATURE) {
      throw new Error("Invalid OTMM file.");
    }
    const start = view.getUint16(4, true);
    const version = view.getUint16(6, true);
    if (version !== OTMM_VERSION) {
      throw new Error(`Unsupported OTMM version: ${version}.`);
    }
    const descriptionLength = view.getUint16(12, true);
    if (14 + descriptionLength > bytes.length || start > bytes.length) {
      throw new Error("Invalid OTMM header.");
    }

    const sectors = new Map();
    let offset = start;
    while (offset + 5 <= bytes.length) {
      const blockX = view.getUint16(offset, true);
      const blockY = view.getUint16(offset + 2, true);
      const z = view.getUint8(offset + 4);
      offset += 5;
      if (blockX === 0xffff || blockY === 0xffff || z > 15) {
        break;
      }
      if (offset + 2 > bytes.length) {
        throw new Error("Truncated OTMM block length.");
      }
      const compressedLength = view.getUint16(offset, true);
      offset += 2;
      if (offset + compressedLength > bytes.length) {
        throw new Error("Truncated OTMM block.");
      }
      const block = await transformDeflate(bytes.slice(offset, offset + compressedLength), "decompress");
      offset += compressedLength;
      if (block.length !== OTMM_BLOCK_BYTES) {
        throw new Error("Invalid OTMM block size.");
      }

      const sectorX = Math.floor(blockX / SECTOR_SIZE);
      const sectorY = Math.floor(blockY / SECTOR_SIZE);
      const key = `${sectorX}:${sectorY}:${z}`;
      let sector = sectors.get(key);
      if (!sector) {
        sector = createEmptySector(sectorX, sectorY, z, metadata);
        sectors.set(key, sector);
      }
      sector.otmmBlocks.add(`${Math.floor((blockX % SECTOR_SIZE) / OTMM_BLOCK_SIZE)}:${Math.floor((blockY % SECTOR_SIZE) / OTMM_BLOCK_SIZE)}`);

      for (let y = 0; y < OTMM_BLOCK_SIZE; y += 1) {
        for (let x = 0; x < OTMM_BLOCK_SIZE; x += 1) {
          const blockIndex = (y * OTMM_BLOCK_SIZE + x) * OTMM_TILE_BYTES;
          const flags = block[blockIndex];
          const color = block[blockIndex + 1];
          const speed = block[blockIndex + 2];
          const worldX = blockX + x;
          const worldY = blockY + y;
          const localX = worldX - sectorX * SECTOR_SIZE;
          const localY = worldY - sectorY * SECTOR_SIZE;
          const index = tileIndex(localX, localY);
          sector.otmmFlags[index] = flags;
          sector.otmmColors[index] = color;
          sector.otmmSpeeds[index] = speed;
          if ((flags & OTMM_FLAG_EMPTY) || (!(flags & OTMM_FLAG_SEEN) && color === 255)) {
            sector.colors[index] = 0;
            sector.speeds[index] = 250;
          } else {
            sector.colors[index] = color === 255 ? 0 : color;
            sector.speeds[index] = flags & (OTMM_FLAG_NOT_PATHABLE | OTMM_FLAG_NOT_WALKABLE)
              ? 255
              : Math.min(250, Math.max(1, speed) * 10);
          }
        }
      }
    }
    return [...sectors.values()];
  }

  function buildOtmmBlock(sectors, blockX, blockY, z) {
    const block = new Uint8Array(OTMM_BLOCK_BYTES);
    for (let y = 0; y < OTMM_BLOCK_SIZE; y += 1) {
      for (let x = 0; x < OTMM_BLOCK_SIZE; x += 1) {
        const worldX = blockX + x;
        const worldY = blockY + y;
        const sectorX = Math.floor(worldX / SECTOR_SIZE);
        const sectorY = Math.floor(worldY / SECTOR_SIZE);
        const sector = sectors.get(`${sectorX}:${sectorY}:${z}`);
        const blockIndex = (y * OTMM_BLOCK_SIZE + x) * OTMM_TILE_BYTES;
        if (!sector) {
          block[blockIndex] = OTMM_FLAG_EMPTY;
          block[blockIndex + 1] = 255;
          block[blockIndex + 2] = 1;
          continue;
        }
        const index = tileIndex(worldX % SECTOR_SIZE, worldY % SECTOR_SIZE);
        let flags = sector.otmmFlags?.[index] ?? 0;
        const color = sector.otmmColors?.[index] ?? sector.colors[index];
        const speed = sector.otmmSpeeds?.[index] ?? 10;
        block[blockIndex] = flags;
        block[blockIndex + 1] = color;
        block[blockIndex + 2] = speed;
      }
    }
    return block;
  }

  async function serializeOtmm(sectorList, options = {}) {
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : () => {};
    const sectors = new Map(sectorList.map((sector) => [
      `${sector.sectorX}:${sector.sectorY}:${sector.z}`,
      sector
    ]));
    const blocks = [];
    const totalBlocks = sectorList.length * 16;
    let processedBlocks = 0;
    onProgress(0, totalBlocks);
    for (const sector of sectorList) {
      const baseX = sector.sectorX * SECTOR_SIZE;
      const baseY = sector.sectorY * SECTOR_SIZE;
      for (let offsetY = 0; offsetY < SECTOR_SIZE; offsetY += OTMM_BLOCK_SIZE) {
        for (let offsetX = 0; offsetX < SECTOR_SIZE; offsetX += OTMM_BLOCK_SIZE) {
          const blockKey = `${offsetX / OTMM_BLOCK_SIZE}:${offsetY / OTMM_BLOCK_SIZE}`;
          if (sector.sourceFormat === "otmm" && !sector.otmmBlocks.has(blockKey)) {
            processedBlocks += 1;
            onProgress(processedBlocks, totalBlocks);
            continue;
          }
          const blockX = baseX + offsetX;
          const blockY = baseY + offsetY;
          const data = buildOtmmBlock(sectors, blockX, blockY, sector.z);
          let hasData = false;
          for (let index = 0; index < data.length; index += OTMM_TILE_BYTES) {
            const flags = data[index];
            const color = data[index + 1];
            const speed = data[index + 2];
            const isDefault = flags === 0 && color === 255 && speed === 10;
            const isEmpty = flags === OTMM_FLAG_EMPTY && color === 255 && speed === 1;
            if (!isDefault && !isEmpty) {
              hasData = true;
              break;
            }
          }
          if (!hasData && sector.sourceFormat !== "otmm") {
            processedBlocks += 1;
            onProgress(processedBlocks, totalBlocks);
            continue;
          }
          const compressed = await transformDeflate(data, "compress");
          blocks.push({ x: blockX, y: blockY, z: sector.z, compressed });
          processedBlocks += 1;
          onProgress(processedBlocks, totalBlocks);
        }
      }
    }

    const description = new TextEncoder().encode("OTMM 1.0");
    const headerSize = 14 + description.length;
    const totalSize = headerSize + blocks.reduce((total, block) => total + 7 + block.compressed.length, 0) + 5;
    const output = new Uint8Array(totalSize);
    const view = new DataView(output.buffer);
    view.setUint32(0, OTMM_SIGNATURE, true);
    view.setUint16(4, headerSize, true);
    view.setUint16(6, OTMM_VERSION, true);
    view.setUint32(8, 0, true);
    view.setUint16(12, description.length, true);
    output.set(description, 14);
    let offset = headerSize;
    for (const block of blocks) {
      view.setUint16(offset, block.x, true);
      view.setUint16(offset + 2, block.y, true);
      view.setUint8(offset + 4, block.z);
      view.setUint16(offset + 5, block.compressed.length, true);
      output.set(block.compressed, offset + 7);
      offset += 7 + block.compressed.length;
    }
    view.setUint16(offset, 0xffff, true);
    view.setUint16(offset + 2, 0xffff, true);
    view.setUint8(offset + 4, 0xff);
    return output;
  }

  return Object.freeze({
    SECTOR_SIZE,
    TILE_COUNT,
    DATA_SIZE,
    FILE_PATTERN,
    OTMM_SIGNATURE,
    OTMM_VERSION,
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
    parseOtmm,
    serializeOtmm,
    getTile,
    setTile,
    worldToSector,
    parseOtmlMarkers,
    createEmptySector,
    movementStatus
  });
});
