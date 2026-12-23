// Genera plugin/page.js: la página del editor con la fuente OpenMono incrustada.
// Uso: node extra/rune-text/build.cjs   (las fuentes salen de fonts/, ver README)
const fs=require("node:fs"),path=require("node:path");
const at=(...p)=>path.join(__dirname,...p);
const face=(w,f)=>`@font-face{font-family:OpenMono;font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(at("fonts",f)).toString("base64")}) format("woff2")}`;
const html=fs.readFileSync(at("src","editor.html"),"utf8").replace("/*FONTS*/",()=>face(400,"openmono-400.woff2")+"\n"+face(700,"openmono-700.woff2"));
fs.writeFileSync(at("plugin","page.js"),"// Generado por build.cjs desde src/editor.html. No editar a mano.\nmodule.exports="+JSON.stringify(html).replace(/\u2028|\u2029/g,c=>"\\u"+c.charCodeAt(0).toString(16))+";\n");
console.log("page.js",fs.statSync(at("plugin","page.js")).size);