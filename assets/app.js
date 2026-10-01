(function ($, Format) {
  "use strict";

  const COMMON_COLORS = [0, 12, 24, 40, 86, 114, 129, 186, 210, 215];
  const REMOVABLE_BLOCKED_COLORS = new Set([24, 121, 129, 207]);
  const BLACK_COLOR = 0;
  const YELLOW_COLOR = 210;
  const REFERENCE_FLOOR = 7;
  const REFERENCE_FLOOR_OPACITY = 0.16;
  const MARKER_ICON_SIZE = 11;
  const MARKER_ICON_COUNT = 14;
  const canvas = document.getElementById("map-canvas");
  const context = canvas.getContext("2d", { alpha: false });
  const markerDialog = document.getElementById("marker-dialog");
  const markerIcons = new Image();
  markerIcons.src = "assets/icons.png";
  markerIcons.addEventListener("load", () => render());

  const state = {
    sectors: new Map(),
    floors: [],
    floor: null,
    directoryHandle: null,
    otmmHandle: null,
    otmmName: "minimap.otmm",
    hasOtmm: false,
    folderName: "",
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    tool: "inspect",
    dragging: false,
    painting: false,
    lastPointer: null,
    selected: null,
    hover: null,
    pendingMarker: null,
    editingMarker: null,
    resizeObserver: null
  };

  function sectorKey(sectorX, sectorY, z) {
    return `${sectorX}:${sectorY}:${z}`;
  }

  function currentSectors() {
    return [...state.sectors.values()].filter((sector) => sector.z === state.floor);
  }

  function allMarkers() {
    return [...state.sectors.values()].flatMap((sector) => (
      sector.markers.map((marker, index) => ({ marker, sector, index }))
    ));
  }

  function mapBounds() {
    const sectors = currentSectors();
    if (!sectors.length) {
      return null;
    }
    const xs = sectors.map((sector) => sector.sectorX);
    const ys = sectors.map((sector) => sector.sectorY);
    return {
      minX: Math.min(...xs) * Format.SECTOR_SIZE,
      minY: Math.min(...ys) * Format.SECTOR_SIZE,
      maxX: (Math.max(...xs) + 1) * Format.SECTOR_SIZE,
      maxY: (Math.max(...ys) + 1) * Format.SECTOR_SIZE
    };
  }

  function makeSectorCanvas(sector) {
    const sectorCanvas = document.createElement("canvas");
    sectorCanvas.width = Format.SECTOR_SIZE;
    sectorCanvas.height = Format.SECTOR_SIZE;
    const sectorContext = sectorCanvas.getContext("2d", { alpha: false });
    const image = sectorContext.createImageData(Format.SECTOR_SIZE, Format.SECTOR_SIZE);

    for (let x = 0; x < Format.SECTOR_SIZE; x += 1) {
      for (let y = 0; y < Format.SECTOR_SIZE; y += 1) {
        const sourceIndex = Format.tileIndex(x, y);
        const pixelIndex = (y * Format.SECTOR_SIZE + x) * 4;
        const rgb = Format.decodeColor(sector.colors[sourceIndex]);
        image.data[pixelIndex] = rgb.r;
        image.data[pixelIndex + 1] = rgb.g;
        image.data[pixelIndex + 2] = rgb.b;
        image.data[pixelIndex + 3] = 255;
      }
    }

    sectorContext.putImageData(image, 0, 0);
    sector.canvas = sectorCanvas;
    sector.context = sectorContext;
  }

  function makeReferenceCanvas(sector, referenceSector) {
    const referenceCanvas = document.createElement("canvas");
    referenceCanvas.width = Format.SECTOR_SIZE;
    referenceCanvas.height = Format.SECTOR_SIZE;
    const referenceContext = referenceCanvas.getContext("2d");
    const image = referenceContext.createImageData(Format.SECTOR_SIZE, Format.SECTOR_SIZE);

    for (let localX = 0; localX < Format.SECTOR_SIZE; localX += 1) {
      for (let localY = 0; localY < Format.SECTOR_SIZE; localY += 1) {
        const sourceIndex = Format.tileIndex(localX, localY);
        if (sector.colors[sourceIndex] !== BLACK_COLOR) {
          continue;
        }
        const pixelIndex = (localY * Format.SECTOR_SIZE + localX) * 4;
        const rgb = Format.decodeColor(referenceSector.colors[sourceIndex]);
        image.data[pixelIndex] = rgb.r;
        image.data[pixelIndex + 1] = rgb.g;
        image.data[pixelIndex + 2] = rgb.b;
        image.data[pixelIndex + 3] = 255;
      }
    }

    referenceContext.putImageData(image, 0, 0);
    sector.referenceCanvas = referenceCanvas;
  }

  function releaseFloorCanvases(floor) {
    for (const sector of state.sectors.values()) {
      if (sector.z === floor) {
        delete sector.canvas;
        delete sector.context;
        delete sector.referenceCanvas;
      }
    }
  }

  function updateSectorPixel(sector, localX, localY) {
    const rgb = Format.decodeColor(Format.getTile(sector, localX, localY).color);
    sector.context.fillStyle = `rgb(${rgb.r} ${rgb.g} ${rgb.b})`;
    sector.context.fillRect(localX, localY, 1, 1);
    delete sector.referenceCanvas;
    if (sector.z === REFERENCE_FLOOR) {
      for (const candidate of state.sectors.values()) {
        if (
          candidate.z < REFERENCE_FLOOR
          && candidate.sectorX === sector.sectorX
          && candidate.sectorY === sector.sectorY
        ) {
          delete candidate.referenceCanvas;
        }
      }
    }
  }

  function resizeCanvas() {
    const rect = canvas.parentElement.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(width * ratio);
    canvas.height = Math.floor(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    render();
  }

  function render() {
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.width / ratio;
    const height = canvas.height / ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.imageSmoothingEnabled = false;
    context.fillStyle = "#11161b";
    context.fillRect(0, 0, width, height);

    if (state.floor === null) {
      return;
    }

    context.save();
    context.translate(state.offsetX, state.offsetY);
    context.scale(state.zoom, state.zoom);

    for (const sector of currentSectors()) {
      if (!sector.canvas) {
        makeSectorCanvas(sector);
      }
      const worldX = sector.sectorX * Format.SECTOR_SIZE;
      const worldY = sector.sectorY * Format.SECTOR_SIZE;
      context.drawImage(sector.canvas, worldX, worldY);

      if (state.zoom >= 0.5) {
        context.strokeStyle = "rgba(255,255,255,.16)";
        context.lineWidth = 1 / state.zoom;
        context.strokeRect(worldX, worldY, Format.SECTOR_SIZE, Format.SECTOR_SIZE);
      }
    }

    if (state.floor >= 0 && state.floor < REFERENCE_FLOOR) {
      context.save();
      context.globalAlpha = REFERENCE_FLOOR_OPACITY;
      for (const sector of currentSectors()) {
        const referenceSector = state.sectors.get(
          sectorKey(sector.sectorX, sector.sectorY, REFERENCE_FLOOR)
        );
        if (!referenceSector) {
          continue;
        }
        if (!sector.referenceCanvas) {
          makeReferenceCanvas(sector, referenceSector);
        }
        context.drawImage(
          sector.referenceCanvas,
          sector.sectorX * Format.SECTOR_SIZE,
          sector.sectorY * Format.SECTOR_SIZE
        );
      }
      context.restore();
    }

    if (state.zoom >= 8) {
      drawTileGrid();
    }

    drawMarkers();
    drawSelection();
    context.restore();
  }

  function drawTileGrid() {
    const width = canvas.clientWidth / state.zoom;
    const height = canvas.clientHeight / state.zoom;
    const startX = Math.floor(-state.offsetX / state.zoom);
    const startY = Math.floor(-state.offsetY / state.zoom);
    const endX = Math.ceil(startX + width);
    const endY = Math.ceil(startY + height);
    context.beginPath();
    for (let x = startX; x <= endX; x += 1) {
      context.moveTo(x, startY);
      context.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += 1) {
      context.moveTo(startX, y);
      context.lineTo(endX, y);
    }
    context.strokeStyle = "rgba(255,255,255,.09)";
    context.lineWidth = 1 / state.zoom;
    context.stroke();
  }

  function drawMarkers() {
    for (const { marker } of allMarkers().filter((item) => item.marker.z === state.floor)) {
      const icon = Math.max(0, Math.min(MARKER_ICON_COUNT - 1, marker.icon));
      const size = MARKER_ICON_SIZE / state.zoom;
      if (markerIcons.complete && markerIcons.naturalWidth) {
        context.drawImage(
          markerIcons,
          icon * MARKER_ICON_SIZE,
          0,
          MARKER_ICON_SIZE,
          MARKER_ICON_SIZE,
          marker.x + 0.5 - size / 2,
          marker.y + 0.5 - size / 2,
          size,
          size
        );
      }
    }
  }

  function drawSelection() {
    if (!state.selected || state.selected.z !== state.floor) {
      return;
    }
    context.strokeStyle = "#ffffff";
    context.lineWidth = 2 / state.zoom;
    context.strokeRect(state.selected.x, state.selected.y, 1, 1);
  }

  function clientToWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.floor((clientX - rect.left - state.offsetX) / state.zoom),
      y: Math.floor((clientY - rect.top - state.offsetY) / state.zoom),
      z: state.floor
    };
  }

  function tileAt(x, y, z) {
    const location = Format.worldToSector(x, y, z);
    const sector = state.sectors.get(sectorKey(location.sectorX, location.sectorY, z));
    if (!sector) {
      return null;
    }
    return {
      ...location,
      x,
      y,
      sector,
      ...Format.getTile(sector, location.localX, location.localY)
    };
  }

  function selectTile(position) {
    const tile = tileAt(position.x, position.y, position.z);
    state.selected = tile;
    if (!tile) {
      $("#selected-position, #selected-sector, #selected-color, #selected-rgb, #selected-speed, #selected-status").text("—");
      render();
      return;
    }
    const rgb = Format.decodeColor(tile.color);
    $("#selected-position").text(`${tile.x}, ${tile.y}, ${tile.z}`);
    $("#selected-sector").text(`${tile.sector.sectorX}, ${tile.sector.sectorY}`);
    $("#selected-color").text(`${tile.color} (${Format.colorToHex(tile.color)})`);
    $("#selected-rgb").text(`${rgb.r}, ${rgb.g}, ${rgb.b}`);
    $("#selected-speed").text(tile.speed);
    $("#selected-status").text(Format.movementStatus(tile.speed));
    render();
  }

  function paintTile(position) {
    const changes = {};
    if ($("#paint-color").prop("checked")) {
      changes.color = Number($("#color-value").val());
    }
    if ($("#paint-speed").prop("checked")) {
      changes.speed = Number($("#speed-value").val());
    }
    if (changes.color === BLACK_COLOR) {
      changes.speed = 250;
      changes.clearInfo = true;
    }
    if (!Object.keys(changes).length) {
      return;
    }

    const brushSize = Number($("#brush-size").val());
    const startOffset = -Math.floor((brushSize - 1) / 2);
    let changed = false;

    for (let offsetX = startOffset; offsetX < startOffset + brushSize; offsetX += 1) {
      for (let offsetY = startOffset; offsetY < startOffset + brushSize; offsetY += 1) {
        const tile = tileAt(position.x + offsetX, position.y + offsetY, position.z);
        if (!tile) {
          continue;
        }
        Format.setTile(tile.sector, tile.localX, tile.localY, changes);
        updateSectorPixel(tile.sector, tile.localX, tile.localY);
        changed = true;
      }
    }

    if (!changed) {
      return;
    }
    updateStats();
    selectTile(position);
  }

  function fitMap() {
    const bounds = mapBounds();
    if (!bounds) {
      return;
    }
    const padding = 36;
    const width = bounds.maxX - bounds.minX;
    const height = bounds.maxY - bounds.minY;
    state.zoom = Math.max(0.05, Math.min(32, Math.min(
      (canvas.clientWidth - padding * 2) / width,
      (canvas.clientHeight - padding * 2) / height
    )));
    state.offsetX = (canvas.clientWidth - width * state.zoom) / 2 - bounds.minX * state.zoom;
    state.offsetY = (canvas.clientHeight - height * state.zoom) / 2 - bounds.minY * state.zoom;
    updateZoomLabel();
    render();
  }

  function setZoom(nextZoom, anchorX, anchorY) {
    const oldZoom = state.zoom;
    const zoom = Math.max(0.05, Math.min(64, nextZoom));
    const worldX = (anchorX - state.offsetX) / oldZoom;
    const worldY = (anchorY - state.offsetY) / oldZoom;
    state.zoom = zoom;
    state.offsetX = anchorX - worldX * zoom;
    state.offsetY = anchorY - worldY * zoom;
    updateZoomLabel();
    render();
  }

  function updateZoomLabel() {
    $("#zoom-label").text(`${Math.round(state.zoom * 100)}%`);
  }

  function updateStats() {
    const dirty = [...state.sectors.values()].filter((sector) => sector.dirty).length;
    $("#folder-name").text(state.folderName || "—");
    $("#sector-count").text(state.sectors.size);
    $("#dirty-count").text(dirty);
    $("#save-all, #export-maps, #export-otmm, #apply-fog, #remove-blocked")
      .prop("disabled", state.sectors.size === 0);
    $("#config-import-label").prop("hidden", !state.hasOtmm);
  }

  function log(message, level) {
    const entry = $("<div>").addClass(level || "info").text(message);
    $("#log").prepend(entry);
  }

  function showLoader(title) {
    $("#loader-title").text(title);
    $("#loader-status").text("Preparing map data...");
    $("#loader-progress").val(0);
    $("#loader").prop("hidden", false);
  }

  function updateLoader(processed, total) {
    const percent = total ? Math.round(processed / total * 100) : 0;
    $("#loader-progress").val(percent);
    $("#loader-status").text(`Compressing blocks: ${processed} / ${total} (${percent}%)`);
  }

  function hideLoader() {
    $("#loader").prop("hidden", true);
  }

  async function createOtmm(title) {
    showLoader(title);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    try {
      return await Format.serializeOtmm([...state.sectors.values()], {
        onProgress: updateLoader
      });
    } finally {
      hideLoader();
    }
  }

  async function readMapFile(file, handle) {
    const metadata = Format.parseFilename(file.name);
    if (!metadata) {
      return null;
    }
    const sector = Format.parseMap(await file.arrayBuffer(), {
      ...metadata,
      file,
      handle
    });
    return sector;
  }

  async function importOtmlFile(file, refresh = true) {
    if (!state.sectors.size) {
      throw new Error("Open .otmm or .map map data before importing config.otml.");
    }
    const { markers, skipped } = Format.parseOtmlMarkers(await file.text());
    for (const [key, sector] of state.sectors) {
      sector.markers = sector.markers.filter((marker) => marker.source !== "otml");
      if (sector.otmlCreated && !sector.markers.length && !sector.dirty) {
        state.sectors.delete(key);
      }
    }

    let imported = 0;
    let duplicates = 0;
    let created = 0;
    let mapped = 0;
    for (const marker of markers) {
      const { sectorX, sectorY } = Format.worldToSector(marker.x, marker.y, marker.z);
      const key = sectorKey(sectorX, sectorY, marker.z);
      let sector = state.sectors.get(key);
      if (!sector) {
        sector = Format.createEmptySector(sectorX, sectorY, marker.z);
        sector.otmlCreated = true;
        state.sectors.set(key, sector);
        created += 1;
      }
      if (sector.markers.some((existing) => (
        existing.x === marker.x && existing.y === marker.y &&
        existing.icon === marker.icon && existing.label === marker.label
      ))) {
        duplicates += 1;
        continue;
      }
      sector.markers.push(marker);
      sector.markerSection = true;
      if (sector.sourceFormat === "map") {
        sector.dirty = true;
        sector.markerDirty = true;
      }
      imported += 1;
      mapped += Number(marker.otmlIcon > 13);
    }

    if (refresh) {
      state.floors = [...new Set([...state.sectors.values()].map((sector) => sector.z))].sort((a, b) => a - b);
      state.floor = state.floors.includes(state.floor) ? state.floor : (state.floors.includes(7) ? 7 : (state.floors[0] ?? null));
      populateFloors();
      renderMarkerList();
      updateStats();
      fitMap();
    }
    log(`Imported ${imported} markers from ${file.name}. Created ${created} empty sectors. ${mapped} directional icons mapped to flags.${duplicates ? ` ${duplicates} duplicates skipped.` : ""}${skipped ? ` ${skipped} invalid markers skipped.` : ""}`);
  }

  async function loadFiles(entries, folderName, directoryHandle) {
    state.sectors.clear();
    state.directoryHandle = directoryHandle || null;
    state.otmmHandle = null;
    state.otmmName = "minimap.otmm";
    state.hasOtmm = false;
    $("#config-import-label").prop("hidden", true);
    state.folderName = folderName || "selected files";

    const otmmEntries = entries.filter((entry) => entry.file.name.toLowerCase().endsWith(".otmm"));
    for (const entry of otmmEntries) {
      try {
        const sectors = await Format.parseOtmm(await entry.file.arrayBuffer(), {
          otmmFile: entry.file,
          otmmHandle: entry.handle
        });
        for (const sector of sectors) {
          state.sectors.set(sectorKey(sector.sectorX, sector.sectorY, sector.z), sector);
        }
        state.hasOtmm ||= sectors.length > 0;
        if (state.otmmName === "minimap.otmm") {
          state.otmmName = entry.file.name;
        }
        if (!state.otmmHandle && entry.handle) {
          state.otmmHandle = entry.handle;
        }
      } catch (error) {
        log(`Could not read ${entry.file.name}: ${error.message}`, "error");
      }
    }

    const maps = entries.filter((entry) => Format.parseFilename(entry.file.name));
    const results = await Promise.allSettled(maps.map((entry) => readMapFile(entry.file, entry.handle)));
    for (const result of results) {
      if (result.status === "fulfilled" && result.value) {
        const sector = result.value;
        state.sectors.set(sectorKey(sector.sectorX, sector.sectorY, sector.z), sector);
      } else if (result.status === "rejected") {
        log(result.reason.message, "error");
      }
    }

    const configEntry = entries.find((entry) => entry.file.name.toLowerCase() === "config.otml");
    let configImported = false;
    if (configEntry) {
      try {
        await importOtmlFile(configEntry.file, false);
        configImported = true;
      } catch (error) {
        log(`Could not read ${configEntry.file.name}: ${error.message}`, "error");
      }
    }

    state.floors = [...new Set([...state.sectors.values()].map((sector) => sector.z))].sort((a, b) => a - b);
    state.floor = state.floors.includes(7) ? 7 : (state.floors[0] ?? null);
    populateFloors();
    renderMarkerList();
    updateStats();
    $("#empty-state").toggle(state.sectors.size === 0);

    if (state.sectors.size) {
      fitMap();
      log(`Loaded ${state.sectors.size} sectors across ${state.floors.length} floors from ${maps.length} .map and ${otmmEntries.length} .otmm files${configImported ? " with config.otml markers" : ""}.`);
    } else {
      log("No files matching the 12312507.map naming format were found.", "error");
    }
  }

  function populateFloors() {
    const select = $("#floor-select").empty().prop("disabled", state.floors.length === 0);
    for (const floor of state.floors) {
      $("<option>").val(floor).text(`Z = ${floor}`).prop("selected", floor === state.floor).appendTo(select);
    }
    updateFloorButtons();
  }

  function setFloor(floor) {
    if (!state.floors.includes(floor)) {
      return;
    }
    const previousFloor = state.floor;
    state.floor = floor;
    state.selected = null;
    if (previousFloor !== floor) {
      releaseFloorCanvases(previousFloor);
    }
    $("#floor-select").val(floor);
    updateFloorButtons();
    render();
  }

  function updateFloorButtons() {
    const floorIndex = state.floors.indexOf(state.floor);
    $("#floor-up").prop("disabled", floorIndex <= 0);
    $("#floor-down").prop("disabled", floorIndex < 0 || floorIndex >= state.floors.length - 1);
  }

  async function openDirectory() {
    if (!window.showDirectoryPicker) {
      $("#directory-input").trigger("click");
      log("This browser does not support direct folder writes. Falling back to file selection.", "info");
      return;
    }
    try {
      const directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
      const entries = [];
      for await (const handle of directoryHandle.values()) {
        if (handle.kind !== "file") {
          continue;
        }
        const file = await handle.getFile();
        entries.push({ file, handle });
      }
      await loadFiles(entries, directoryHandle.name, directoryHandle);
    } catch (error) {
      if (error.name !== "AbortError") {
        log(`Could not open the folder: ${error.message}`, "error");
      }
    }
  }

  async function saveSector(sector) {
    const bytes = Format.serializeMap(sector);
    if (sector.handle && sector.handle.createWritable) {
      const writable = await sector.handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      sector.dirty = false;
      sector.tileDirty = false;
      sector.markerDirty = false;
      return "saved";
    }
    downloadBlob(bytes, sector.name, "application/octet-stream");
    return "downloaded";
  }

  async function saveAll() {
    const dirty = [...state.sectors.values()].filter((sector) => sector.dirty);
    try {
      for (const sector of dirty.filter((item) => item.sourceFormat === "map")) {
        await saveSector(sector);
      }
      const dirtyOtmm = dirty.filter((sector) => sector.sourceFormat === "otmm" && sector.tileDirty);
      if (dirtyOtmm.length) {
        const bytes = await createOtmm("Saving OTMM");
        if (state.otmmHandle) {
          const writable = await state.otmmHandle.createWritable();
          await writable.write(bytes);
          await writable.close();
        } else {
          downloadBlob(bytes, state.otmmName || "minimap.otmm", "application/octet-stream");
        }
        for (const sector of dirtyOtmm) {
          sector.tileDirty = false;
          sector.dirty = sector.markerDirty === true;
        }
      }
      updateStats();
      const unsavedMarkers = [...state.sectors.values()].some((sector) => sector.sourceFormat === "otmm" && sector.markerDirty);
      log(unsavedMarkers
        ? "OTMM cannot store marker changes. Export .map ZIP to save them."
        : (dirty.length ? "Changes saved." : "No changes to save."));
    } catch (error) {
      log(`Save failed: ${error.message}`, "error");
    }
  }

  function downloadBlob(data, filename, type) {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportMaps() {
    showLoader("Exporting .map ZIP");
    try {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const zip = new JSZip();
      const sectors = [...state.sectors.values()];
      sectors.forEach((sector, index) => {
        zip.file(sector.name, Format.serializeMap(sector), { binary: true });
        const percent = Math.round((index + 1) / sectors.length * 25);
        $("#loader-progress").val(percent);
        $("#loader-status").text(`Adding map files: ${index + 1} / ${sectors.length}`);
      });
      const archive = await zip.generateAsync({
        type: "blob",
        compression: "DEFLATE",
        compressionOptions: { level: 6 },
        mimeType: "application/zip"
      }, (metadata) => {
        const percent = 25 + Math.round(metadata.percent * 0.75);
        $("#loader-progress").val(percent);
        $("#loader-status").text(`Compressing ${metadata.currentFile || "archive"} (${percent}%)`);
      });
      downloadBlob(archive, "Automap.zip", "application/zip");
      log(`Exported ${state.sectors.size} .map files to Automap.zip.`);
    } catch (error) {
      log(`.map ZIP export failed: ${error.message}`, "error");
    } finally {
      hideLoader();
    }
  }

  async function exportOtmm() {
    try {
      const bytes = await createOtmm("Exporting OTMM");
      downloadBlob(bytes, state.otmmName || "minimap.otmm", "application/octet-stream");
      log(`Exported ${state.sectors.size} sectors to ${state.otmmName || "minimap.otmm"}.`);
    } catch (error) {
      log(`OTMM export failed: ${error.message}`, "error");
    }
  }

  function applyFogOfWar() {
    let changedSectors = 0;
    let changedTiles = 0;

    for (const sector of state.sectors.values()) {
      let sectorChanged = false;
      for (let localX = 0; localX < Format.SECTOR_SIZE; localX += 1) {
        for (let localY = 0; localY < Format.SECTOR_SIZE; localY += 1) {
          if ((localX + localY) % 2 !== 0) {
            continue;
          }
          const index = Format.tileIndex(localX, localY);
          if (sector.colors[index] === YELLOW_COLOR || sector.colors[index] === BLACK_COLOR) {
            continue;
          }
          Format.setTile(sector, localX, localY, { color: BLACK_COLOR });
          if (sector.canvas) {
            updateSectorPixel(sector, localX, localY);
          }
          sectorChanged = true;
          changedTiles += 1;
        }
      }
      if (sectorChanged) {
        sector.dirty = true;
        changedSectors += 1;
      }
    }

    updateStats();
    if (state.selected) {
      selectTile(state.selected);
    } else {
      render();
    }
    log(`Fog of war applied to ${changedTiles} tiles across ${changedSectors} sectors.`);
  }

  function removeBlocked() {
    let changedSectors = 0;
    let changedTiles = 0;

    for (const sector of state.sectors.values()) {
      let sectorChanged = false;
      for (let localX = 0; localX < Format.SECTOR_SIZE; localX += 1) {
        for (let localY = 0; localY < Format.SECTOR_SIZE; localY += 1) {
          const index = Format.tileIndex(localX, localY);
          if (sector.speeds[index] !== 255 || !REMOVABLE_BLOCKED_COLORS.has(sector.colors[index])) {
            continue;
          }
          Format.setTile(sector, localX, localY, { speed: 250 });
          sectorChanged = true;
          changedTiles += 1;
        }
      }
      if (sectorChanged) {
        changedSectors += 1;
      }
    }

    updateStats();
    if (state.selected) {
      selectTile(state.selected);
    }
    log(`Removed blocked status from ${changedTiles} tiles across ${changedSectors} sectors.`);
  }

  function openMarkerDialog(position) {
    const tile = tileAt(position.x, position.y, position.z);
    if (!tile) {
      return;
    }
    state.pendingMarker = position;
    state.editingMarker = null;
    $("#marker-position").text(`X ${position.x}, Y ${position.y}, Z ${position.z}`);
    $("#marker-label").val("");
    setMarkerIcon(0);
    $("#marker-dialog-title").text("Add marker");
    $("#confirm-marker").text("Add");
    markerDialog.showModal();
    $("#marker-label").trigger("focus");
  }

  function openMarkerEditor(marker, sector) {
    jumpToMarker(marker);
    state.pendingMarker = null;
    state.editingMarker = { marker, sector };
    $("#marker-position").text(`X ${marker.x}, Y ${marker.y}, Z ${marker.z}`);
    $("#marker-label").val(marker.label);
    setMarkerIcon(marker.icon);
    $("#marker-dialog-title").text("Edit marker");
    $("#confirm-marker").text("Save");
    markerDialog.showModal();
    $("#marker-label").trigger("focus");
  }

  function saveMarkerDialog() {
    if (state.editingMarker) {
      const { marker, sector } = state.editingMarker;
      marker.label = $("#marker-label").val().trim();
      marker.icon = Number($("#marker-icon").val());
      delete marker.commentBytes;
      delete marker.originalLabel;
      sector.markerSection = true;
      sector.markerDirty = true;
      sector.dirty = true;
      state.editingMarker = null;
      renderMarkerList();
      updateStats();
      render();
      return;
    }

    if (!state.pendingMarker) {
      return;
    }
    const label = $("#marker-label").val().trim();
    const tile = tileAt(state.pendingMarker.x, state.pendingMarker.y, state.pendingMarker.z);
    if (!tile) {
      return;
    }
    tile.sector.markers.push({
      ...state.pendingMarker,
      label,
      icon: Number($("#marker-icon").val())
    });
    tile.sector.markerSection = true;
    tile.sector.markerDirty = true;
    tile.sector.dirty = true;
    state.pendingMarker = null;
    renderMarkerList();
    updateStats();
    render();
  }

  function renderMarkerList() {
    const list = $("#marker-list").empty();
    const markers = allMarkers()
      .sort((a, b) => a.marker.z - b.marker.z || a.marker.label.localeCompare(b.marker.label));
    if (!markers.length) {
      list.append($("<p>").addClass("hint").text("No markers."));
      return;
    }
    for (const { marker, sector, index } of markers) {
      const row = $("<div>").addClass("marker-row");
      $("<button>")
        .addClass("marker-jump")
        .append($("<span>").addClass("marker-sprite").css("background-position-x", `${-marker.icon * MARKER_ICON_SIZE}px`))
        .append($("<span>").text(marker.label || `Symbol ${marker.icon + 1}`))
        .append($("<small>").text(`${marker.x}, ${marker.y}, ${marker.z}`))
        .on("click", () => openMarkerEditor(marker, sector))
        .appendTo(row);
      $("<button>")
        .addClass("marker-delete")
        .attr("title", "Delete marker")
        .text("×")
        .on("click", () => {
          sector.markers.splice(index, 1);
          sector.markerSection = true;
          sector.markerDirty = true;
          sector.dirty = true;
          renderMarkerList();
          updateStats();
          render();
        })
        .appendTo(row);
      list.append(row);
    }
  }

  function jumpToMarker(marker) {
    setFloor(marker.z);
    state.offsetX = canvas.clientWidth / 2 - (marker.x + 0.5) * state.zoom;
    state.offsetY = canvas.clientHeight / 2 - (marker.y + 0.5) * state.zoom;
    selectTile(marker);
  }

  function buildSwatches() {
    const container = $("#common-colors");
    for (const value of COMMON_COLORS) {
      $("<button>")
        .attr({ title: `Color ${value}`, "aria-label": `Color ${value}` })
        .data("color", value)
        .css("background", Format.colorToHex(value))
        .on("click", () => setColorValue(value))
        .appendTo(container);
    }
  }

  function buildMarkerIcons() {
    const container = $("#marker-icons").empty();
    for (let icon = 0; icon < MARKER_ICON_COUNT; icon += 1) {
      $("<button>")
        .attr({
          type: "button",
          role: "radio",
          title: `Symbol ${icon + 1}`,
          "aria-label": `Symbol ${icon + 1}`,
          "aria-checked": "false"
        })
        .data("icon", icon)
        .append($("<span>").addClass("marker-sprite").css("background-position-x", `${-icon * MARKER_ICON_SIZE}px`))
        .on("click", () => setMarkerIcon(icon))
        .appendTo(container);
    }
  }

  function setMarkerIcon(icon) {
    const value = Math.max(0, Math.min(MARKER_ICON_COUNT - 1, Number(icon) || 0));
    $("#marker-icon").val(value);
    $("#marker-icons button")
      .removeClass("active")
      .attr("aria-checked", "false")
      .filter(function () {
        return $(this).data("icon") === value;
      })
      .addClass("active")
      .attr("aria-checked", "true");
  }

  function setColorValue(value) {
    $("#color-value").val(value);
    $("#color-output").text(value);
    $("#common-colors button")
      .removeClass("active")
      .attr("aria-pressed", "false")
      .filter(function () {
        return $(this).data("color") === value;
      })
      .addClass("active")
      .attr("aria-pressed", "true");
  }

  function bindEvents() {
    $("#open-directory").on("click", openDirectory);
    $("#directory-input").on("change", async function () {
      const files = [...this.files];
      if (files.length && files.every((file) => file.name.toLowerCase().endsWith(".otml"))) {
        try {
          await importOtmlFile(files[0]);
        } catch (error) {
          log(`Could not import ${files[0].name}: ${error.message}`, "error");
        }
        this.value = "";
        return;
      }
      const folder = files[0]?.webkitRelativePath?.split("/")[0] || "selected files";
      await loadFiles(files.map((file) => ({ file, handle: null })), folder, null);
      this.value = "";
    });
    $("#config-input").on("change", async function () {
      const file = this.files[0];
      if (file) {
        try {
          await importOtmlFile(file);
        } catch (error) {
          log(`Could not import ${file.name}: ${error.message}`, "error");
        }
      }
      this.value = "";
    });
    $("#save-all").on("click", saveAll);
    $("#export-maps").on("click", exportMaps);
    $("#export-otmm").on("click", exportOtmm);
    $("#apply-fog").on("click", applyFogOfWar);
    $("#remove-blocked").on("click", removeBlocked);
    $("#fit-map").on("click", fitMap);
    $("#zoom-in").on("click", () => setZoom(state.zoom * 2, canvas.clientWidth / 2, canvas.clientHeight / 2));
    $("#zoom-out").on("click", () => setZoom(state.zoom / 2, canvas.clientWidth / 2, canvas.clientHeight / 2));

    $("#floor-select").on("change", function () {
      setFloor(Number(this.value));
    });
    $("#floor-up").on("click", function () {
      const floorIndex = state.floors.indexOf(state.floor);
      if (floorIndex > 0) {
        setFloor(state.floors[floorIndex - 1]);
      }
    });
    $("#floor-down").on("click", function () {
      const floorIndex = state.floors.indexOf(state.floor);
      if (floorIndex >= 0 && floorIndex < state.floors.length - 1) {
        setFloor(state.floors[floorIndex + 1]);
      }
    });

    $(".tool").on("click", function () {
      $(".tool").removeClass("active");
      $(this).addClass("active");
      state.tool = $(this).data("tool");
      canvas.dataset.tool = state.tool;
    });

    $("#speed-value").on("input", function () {
      $("#speed-output").text(this.value);
    });
    $("#brush-size").on("input", function () {
      $("#brush-size-output").text(`${this.value} × ${this.value}`);
    });
    $(".quick-values button").on("click", function () {
      const speed = $(this).data("speed");
      $("#speed-value").val(speed);
      $("#speed-output").text(speed);
    });

    canvas.addEventListener("pointerdown", (event) => {
      canvas.setPointerCapture(event.pointerId);
      state.lastPointer = { x: event.clientX, y: event.clientY };
      const position = clientToWorld(event.clientX, event.clientY);
      if (event.button === 1 || event.button === 2 || state.tool === "pan" || event.shiftKey) {
        state.dragging = true;
      } else if (state.tool === "paint") {
        state.painting = true;
        paintTile(position);
      } else if (state.tool === "marker") {
        openMarkerDialog(position);
      } else {
        selectTile(position);
      }
    });
    canvas.addEventListener("pointermove", (event) => {
      const position = clientToWorld(event.clientX, event.clientY);
      state.hover = position;
      $("#coordinates").text(`X ${position.x} · Y ${position.y} · Z ${position.z ?? "—"}`);
      if (state.dragging && state.lastPointer) {
        state.offsetX += event.clientX - state.lastPointer.x;
        state.offsetY += event.clientY - state.lastPointer.y;
        render();
      } else if (state.painting) {
        paintTile(position);
      }
      state.lastPointer = { x: event.clientX, y: event.clientY };
    });
    const endPointer = () => {
      state.dragging = false;
      state.painting = false;
      state.lastPointer = null;
    };
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);
    canvas.addEventListener("contextmenu", (event) => event.preventDefault());
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      setZoom(
        state.zoom * (event.deltaY < 0 ? 1.25 : 0.8),
        event.clientX - rect.left,
        event.clientY - rect.top
      );
    }, { passive: false });

    markerDialog.addEventListener("close", () => {
      if (markerDialog.returnValue === "default") {
        saveMarkerDialog();
      } else {
        state.pendingMarker = null;
        state.editingMarker = null;
      }
    });
    $("#confirm-marker").on("click", () => {
      markerDialog.returnValue = "default";
    });

    window.addEventListener("beforeunload", (event) => {
      if ([...state.sectors.values()].some((sector) => sector.dirty)) {
        event.preventDefault();
      }
    });
  }

  $(function () {
    buildSwatches();
    buildMarkerIcons();
    bindEvents();
    setColorValue(40);
    state.resizeObserver = new ResizeObserver(resizeCanvas);
    state.resizeObserver.observe(canvas.parentElement);
    canvas.dataset.tool = state.tool;
    log("Ready. Open .map or .otmm minimap files.");
  });
})(jQuery, TibiaMapFormat);
