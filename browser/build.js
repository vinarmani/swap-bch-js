// Bundles the library for browsers into dist/
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');

for (const minify of [false, true]) {
    esbuild.buildSync({
        absWorkingDir: root,
        entryPoints: ['index.js'],
        outfile: minify ? 'dist/swap-bch-js.min.js' : 'dist/swap-bch-js.js',
        bundle: true,
        minify,
        platform: 'browser',
        format: 'iife',
        globalName: 'swap',
        define: { global: 'globalThis' },
        inject: [path.join(__dirname, 'globals.js')],
        alias: {
            assert: 'assert/',
            buffer: 'buffer/',
            events: 'events/',
            path: 'path-browserify',
            querystring: path.join(__dirname, 'querystring.js'),
            url: path.join(__dirname, 'url.js'),
            util: 'util/'
        }
    });
}
