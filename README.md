# Tibia Minimap Editor

A browser-based editor for Tibia binary minimap files.

## Supported format

The editor can load Tibia `.map` sector files and OTClient `.otmm` minimap containers in the same session. When both formats contain the same 256×256 sector, the `.map` sector takes precedence.

### Tibia `.map`

The filename uses the `%03d%03d%02d.map` pattern: sector X, sector Y, and floor Z.

Each file contains:

1. 65,536 bytes of tile color indexes.
2. 65,536 bytes of movement cost/status values.
3. A native marker section when supported by the file.

The tile index is `localX * 256 + localY`. Colors use a 6x6x6 palette:

```text
R = 51 * floor(color / 36)
G = 51 * (floor(color / 6) % 6)
B = 51 * (color % 6)
```

Movement cost `255` means blocked. Value `250` is the default for an unexplored tile.

The native marker section starts with a 32-bit marker count. Each marker contains 32-bit X and Y coordinates, a 32-bit symbol index from 0 to 13, and a comment stored as a 16-bit byte length followed by the comment bytes. Comments are optional and limited to 99 bytes.

### OTClient `.otmm`

OTMM version 1 stores zlib-compressed 64×64 blocks. Every tile contains one byte of flags, one color byte, and one speed byte in units of 10. The editor can export all loaded sectors to one `.otmm` file or to one `Automap.zip` archive containing individual `.map` sector files.

Native `.map` markers are retained in the editor but are not included in `.otmm`, because the inspected OTClient OTMM format has no marker section.

The Fog of war action changes alternating tiles in every loaded sector to black. Yellow tiles with palette index `210` are preserved because they represent stairs, teleports, and other location transitions.
