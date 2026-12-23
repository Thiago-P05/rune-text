const assert=require("node:assert/strict");
const disk={"a.txt":"hola\r\n","b.txt":"dos",".env":"privado","doc.md":"# Hola\n\nTexto **fuerte** y \`código\`.\n"};
let session={id:"1",directory:"D:/AI AIGrowth",serverId:"local"},panel,writes=0,alerts=[],confirms=[],confirmResult=false,menuResult=null,clipboard="";
const commands={},editors=[],ui={};
for(const kind of ["row","col"])ui[kind]=(props,children)=>({type:kind,props,children:children||[]});
ui.text=(s,props)=>({type:"text",props:{...props,text:s}});
ui.icon=(name,props)=>({type:"icon",props:{name,...props}});
ui.box=props=>({type:"box",props});
ui.iconButton=props=>({type:"iconButton",props});
ui.field=props=>({type:"field",props});
ui.frame=(props,children)=>({type:"frame",props,children:children||[]});
ui.fileTree=props=>({type:"tree",props});
ui.markdown=props=>({type:"markdown",props});
ui.embed=props=>({type:"embed",props});
ui.hex=s=>s;
let gate=null;global.task={delay:(s,f)=>timers.push(f)};const timers=[];
let sidebarOpen=true,engine=true,nextId=0,onMessage;
// Página simulada: guarda el texto como el textarea real.
const web={},Embeds={Available:()=>engine,CreateAsync:async o=>{assert(o.html.includes("__load"));if(gate)await gate;const id="e"+nextId++;web[id]={text:null};return id;},Close:id=>{delete web[id];},
  EvalAsync:async(id,js)=>{const g=web[id];if(!g)throw Error("cerrado");if(js.startsWith("typeof"))return true;if(js==="window.__text()")return g.text;
    const [p,t]=JSON.parse("["+js.slice(js.indexOf("(")+1,-1)+"]");g.path=p;g.text=t;return true;},Message:{Connect:f=>{onMessage=f;}}};
const settle=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
ui.panelSidebar=(props,[sidebar,main])=>({type:"panelSidebar",props,sidebar,main});
const makeTree=()=>({Find:q=>Object.keys(disk).filter(p=>p.includes(q)).sort()});
const ws={
  OpenTree:()=>makeTree(),
  StatAsync:async path=>({exists:path in disk,isDir:false,size:disk[path]?.length||0}),
  ReadFileAsync:async path=>({text:disk[path]}),
  WriteFileAsync:async (path,v)=>{writes++;disk[path]=v;return {ok:true};}
};
const ctx={
  GetService:n=>({Workspace:ws,Layout:{PanelState:()=>"visible",PanelSidebar:()=>({opened:sidebarOpen,width:256,side:"start"})},Sessions:{Routed:()=>session},Servers:{Current:()=>"local"},Embeds,
    Dialog:{ConfirmAsync:async o=>{confirms.push(o);return confirmResult;},AlertAsync:async o=>{alerts.push(o);}},
    System:{CopyText:t=>{clipboard=t;},Reveal:p=>{},Now:()=>0},Menu:{OpenAsync:async()=>menuResult}})[n],
  CreateSignal:()=>({Fire(){},Version(){return 0}}),
  CreateEditor:()=>{const state={t:"",focused:true};const ed={Changed:{Connect(fn){ed.cb=fn;}},Focused:()=>state.focused,Text:()=>state.t,Focus(){state.focused=true;},SetText(v){state.t=v;if(ed.cb)ed.cb(v);}};ed._state=state;editors.push(ed);return ed;},
  AddPanel:p=>panel=p,AddCommand:c=>commands[c.id]=c,BindHotState(){}
};
Function("require","module",require("node:fs").readFileSync(__dirname+"/plugin/init.js","utf8"))(n=>n==="@opencode/ui"?ui:n==="./page"?require("./plugin/page.js"):{defineWindow:f=>f(ctx)},{});
const walk=node=>!node?[]:[node,...(Array.isArray(node)?node.flatMap(walk):node.children?node.children.flatMap(walk):node.sidebar||node.main?[node.sidebar,node.main].flatMap(walk):[])];
const view=()=>walk(panel.render(null,{sessionId:session.id,directory:session.directory,width:1056,height:976}));
const byKey=key=>view().find(x=>x.props?.key===key);
const field=slot=>byKey("body"+slot);
(async()=>{
 assert.equal(panel.width,960);assert.equal(panel.wide,true);assert.equal(panel.title,"Editor Archivos");assert.equal(panel.icon,"files");assert.equal(commands.open.title,"Abrir Editor Archivos");
 const root=byKey("editor-frame");assert.equal(root.type,"panelSidebar");assert.equal(root.props.locked,true);assert.equal(root.props.width,256);
 assert.equal(view().filter(x=>x.type==="iconButton"&&x.props.text).length,0,"no flat provisional button list");
 assert.equal(byKey("project-menu").props.role,"button");assert.equal(byKey("project-menu").props.border,"#242424");
 const tree=()=>byKey("workspace-tree").props;
 assert.equal(byKey("filter").props.variant,"filter");assert.equal(byKey("filter").props.placeholder,"Filtrar archivos");
 assert.ok(view().some(x=>x.props?.text==="Abrir archivo"));
 await tree().onSelect({path:"../fuera.txt"});assert.equal(writes,0);assert(alerts.some(x=>x.body.includes("fuera del proyecto")));
 await tree().onSelect({path:"nota.md"});assert.equal(writes,0);assert(alerts.some(x=>x.body.includes("no existe")));
 const showing=async()=>{view();await settle();return byKey("page-"+slotOf());};
 const slotOf=()=>view().find(x=>/^copy-/.test(x.props?.key||"")).props.key.split("-")[1];
 const pageOf=async()=>{const n=await showing();assert(n,"embed visible");return web[n.props.embed];};
 const type=async v=>{const n=await showing();web[n.props.embed].text=v;onMessage(n.props.embed,{k:"text",v});};
 await tree().onSelect({path:"a.txt"});assert.equal(tree().selectedPath,"a.txt");assert.equal(byKey("editor-frame").props.locked,false);
 assert.deepEqual(await pageOf(),{path:"a.txt",text:"hola\n"},"opens straight in the colored editor");
 assert.equal(byKey("toggle-view-0"),undefined,"no source view");assert.equal(byKey("edit-0"),undefined);assert.equal(byKey("save-file"),undefined);
 sidebarOpen=false;assert(byKey("project-bar"));sidebarOpen=true;assert.equal(byKey("project-bar"),undefined);
 await type("cambio\n");assert.equal(byKey("save-file").props.icon,"save");
 (await pageOf()).text="cambio final\n"; // tecleado que todavía no llegó
 await byKey("save-file").props.onPress();assert.equal(disk["a.txt"],"cambio final\r\n","saves the page's latest text");assert.equal(writes,1);assert.equal(byKey("save-file"),undefined);
 await tree().onSelect({path:"b.txt"});assert.equal((await pageOf()).text,"dos");await settle();assert.equal(Object.keys(web).length,3,"one page per file plus a warm spare");
 assert(byKey("open-tabs"));byKey("file-tab-0").props.onPress();assert.equal((await pageOf()).text,"cambio final\n");
 { const n=await showing();web[n.props.embed].text="con atajo\n";onMessage(n.props.embed,{k:"save",v:"con atajo\n"});await settle();assert.equal(disk["a.txt"],"con atajo\r\n","Ctrl+S inside the page");assert.equal(writes,2); }
 await type("cambio local\n");disk["a.txt"]="externo";await byKey("save-file").props.onPress();assert.equal(writes,2);assert(alerts.some(x=>x.body.includes("cambió fuera")));assert.equal((await pageOf()).text,"cambio local\n");
 menuResult="close";confirmResult=false;await byKey("more-0").props.onPress();assert.equal(confirms.length,1);assert.equal(confirms[0].destructive,true);assert.equal(tree().selectedPath,"a.txt");
 confirmResult=true;await byKey("more-0").props.onPress();assert.equal(confirms.length,2);assert.equal(tree().selectedPath,"b.txt");assert.equal(Object.keys(web).length,2,"closing frees its page");
 await byKey("more-1").props.onPress();assert(view().some(x=>x.props?.text==="Abrir archivo"));
 session.id="2";assert.equal(tree().selectedPath,undefined);session.id="1";
 editors[12].SetText("b");assert.equal(tree().filter,"b");
 await tree().onSelect({path:"doc.md"});
 const md=()=>byKey("markdown-0");
 assert.equal(md().props.source,disk["doc.md"]);assert.equal(md().props.size,14.65);assert.equal(byKey("preview-card").props.radius,8);assert.equal(byKey("markdown-column").props.w,"74%");
 assert.equal(byKey("toggle-view-0").props.icon,"edit");byKey("toggle-wrap-0").props.onPress();assert.equal(byKey("markdown-column").props.w,"92%");
 await byKey("copy-0").props.onPress();assert.equal(clipboard,disk["doc.md"]);
 disk["doc.md"]="# Desde disco\n";await byKey("toggle-view-0").props.onPress();assert.equal(md(),undefined);assert.equal((await pageOf()).text,"# Desde disco\n","edit starts from disk");
 assert.deepEqual(view().filter(x=>x.type==="iconButton").map(x=>x.props.icon),["eye","copy","ellipsis"],"no duplicated controls");
 (await pageOf()).text="# Editado\n";await byKey("toggle-view-0").props.onPress();assert.equal(md().props.source,"# Editado\n","preview shows unsaved text");
 editors[0]._state.focused=false;await commands.save.run();assert.equal(disk["doc.md"],"# Editado\n");
 for(const p of [".env","opencode.json","clave.pem"]){
  disk[p]="A=1\r\n";const n=alerts.length;await tree().onSelect({path:p});assert.equal(alerts.length,n,p);assert.equal((await pageOf()).path,p);
  await type("A=2\n");await byKey("save-file").props.onPress();assert.equal(disk[p],"A=2\r\n");
 }
 // Página suspendida por Rune: se rehace con el texto, nunca se guarda vacía.
 { const n=await showing(),was=disk["clave.pem"],w0=writes;await type("A=3\n");web[n.props.embed].text=null;await byKey("save-file").props.onPress();assert.equal(disk["clave.pem"],"A=3\r\n");assert.equal(writes,w0+1);assert.equal((await pageOf()).text,"A=3\n"); }
 { const n=await showing();delete web[n.props.embed];await byKey("copy-"+slotOf()).props.onPress();assert.equal(clipboard,"A=3\n");assert.equal((await pageOf()).text,"A=3\n"); }
 // Motor lento: el texto se ve ya, después se puede escribir en el campo nativo y nada se pierde.
 await settle();
 { let go;gate=new Promise(r=>go=r);disk["y1.txt"]="uno";disk["y2.txt"]="dos\ntres";
  await tree().onSelect({path:"y1.txt"});assert.equal((await pageOf()).text,"uno","warm spare is instant");
  timers.length=0;await tree().onSelect({path:"y2.txt"});await settle();assert(byKey("page-wait"));assert(view().some(x=>x.props?.text==="tres"),"text shows while the page loads");await settle();
  timers.splice(0).forEach(f=>f());await settle();const f=field(slotOf());assert(f,"slow engine: native field");
  f.props.editor._state.focused=true;f.props.editor.SetText("escrito mientras carga");gate=null;go();await settle();assert(field(slotOf()),"not swapped while typing");
  f.props.editor._state.focused=false;timers.splice(0).forEach(f=>f());assert.equal((await pageOf()).text,"escrito mientras carga"); }
 // Sin motor web queda el campo nativo.
 engine=false;disk["z.txt"]="z";await tree().onSelect({path:"z.txt"});view();await settle();assert.equal(field(slotOf()).props.editor.Text(),"z");
 console.log("OK: colored editor pages, preview toggle, late typing, Ctrl+S, CRLF, tabs, conflict, .env/keys, fallback, session switch");
})().catch(e=>{console.error(e);process.exitCode=1});
