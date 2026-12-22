# Third-party licenses

## spectral.js

The spectral reflectance tables in `src/spectralData.ts` and the Kubelka–Munk mixing approach in `src/pigment.ts` are derived from [spectral.js](https://github.com/rvanwijnen/spectral.js) v3.0.0.

```
MIT License

Copyright (c) 2025 Ronald van Wijnen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.```

## lcms-wasm and Little CMS

ICC colour conversion uses [lcms-wasm](https://github.com/mattdesl/lcms-wasm) (MIT, © Matt DesLauriers), a WebAssembly build of [Little CMS](https://github.com/mm2/Little-CMS) (MIT, © Marti Maria Saguer). Both are MIT licensed; see `node_modules/lcms-wasm/LICENSE.md` and the Little CMS repository for the full texts.

## FOGRA39L coated ICC profile

`public/icc/FOGRA39L_coated.icc` comes from the [colord](https://github.com/hughsie/colord) project (`data/profiles/`), © 2012 Richard Hughes, released under **CC0-1.0**. It is built from the FOGRA39 characterization data.

## CSS named colours

The built-in colour library is the list of named colours from the W3C CSS Color Module Level 4 specification.
