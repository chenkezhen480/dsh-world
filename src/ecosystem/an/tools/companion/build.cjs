const fs = require('node:fs')
require('esbuild').buildSync({
 entryPoints:['companion-render.js'],bundle:true,minify:true,target:'es2020',
 platform:'browser',format:'iife',globalName:'ShoreKit',outfile:'companion-kit.js'
})
const kit='companion-kit.js'
fs.writeFileSync(kit, fs.readFileSync(kit,'utf8').replace(/[ \t]+$/gm,'').trimEnd()+'\n')
