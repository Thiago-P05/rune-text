const ui=require("@opencode/ui");
const plugin=require("@opencode/plugin");
const page=require("./page");
const id="rune-text";
const clean=s=>s.replace(/\r\n/g,"\n");
// Any project file opens, .env and keys included: only names invalid on Windows are refused.
const safe=name=>!!name && !/[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) &&
  !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?$/i.test(name);
const allowedPath=p=>typeof p==="string" && p.length<500 && !p.startsWith("/") && !p.includes("\\") &&
  p.split("/").every(x=>x && x!=="." && x!==".." && safe(x));
const byteLength=s=>{
  let n=0;
  for(let i=0;i<s.length;i++){
    const c=s.charCodeAt(i);
    if(c<128)n++;
    else if(c<2048)n+=2;
    else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){n+=4;i++;}
    else n+=3;
  }
  return n;
};
const leaf=p=>p.split("/").pop();
const projectName=p=>p.replace(/[\\/]+$/g,"").split(/[\\/]/).pop()||p;
const isMarkdown=p=>/\.(?:md|markdown)$/i.test(p);
// preview: Markdown renderizado; edit: editor con colores.
const modeOf=t=>t.mode==="preview"&&isMarkdown(t.path)?"preview":"edit";
const wait=s=>new Promise(r=>{if(typeof task!=="undefined")task.delay(s,r);else setTimeout(r,s*1000);});
module.exports=plugin.defineWindow(ctx=>{
  const get=n=>ctx.GetService(n), layout=get("Layout"), ws=get("Workspace");
  const signal=ctx.CreateSignal(), refresh=()=>signal.Fire();
  // Host-owned fields: text, caret and undo survive plugin reloads. Keep tab slots stable.
  const editors=Array.from({length:12},()=>ctx.CreateEditor(""));
  const filterEd=ctx.CreateEditor("");
  let query="";
  const states=new Map();
  // Colored editor: one isolated page per open file, so each keeps its own undo history. The host
  // Editor of the slot stays the source of truth for saving, preview, dirty state and reloads.
  let E=null;try{E=get("Embeds");}catch(_){}
  const web=()=>{try{return !!E&&E.Available();}catch(_){return false;}};
  const pages=new Map();
  const drop=eid=>{if(eid)try{E.Close(eid);}catch(_){}};
  const closePage=slot=>{const g=pages.get(slot);pages.delete(slot);if(g)drop(g.id);};
  const loadPage=(g,t)=>E.EvalAsync(g.id,"window.__load("+JSON.stringify(t.path)+","+JSON.stringify(clean(editors[t.slot].Text())).replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029")+")");
  const loadedApi=async eid=>{
    // Primero seguido, para no sumar espera; después más espaciado, por si el motor recién arranca.
    for(let i=0;i<220;i++){
      let ok=false;try{ok=await E.EvalAsync(eid,"typeof window.__load==='function'");}catch(_){}
      if(ok===true)return;
      await wait(i<40?0.025:0.15);
    }
    throw Error("la página no cargó");
  };
  async function makePage(){
    const eid=await E.CreateAsync({html:page,title:"Editor",width:640,height:800,backgroundColor:"#0E0E0E"});
    try{await loadedApi(eid);}catch(e){drop(eid);throw e;}
    return eid;
  }
  // Siempre hay una página vacía lista: arrancar el motor y crearla es lo que demora.
  let spare=null,spareFails=0;
  const warm=()=>{
    if(spare||spareFails>2||!web())return;
    const made=spare=makePage();
    made.then(()=>{spareFails=0;},()=>{spareFails++;if(spare===made)spare=null;});
  };
  async function ensurePage(t){
    if(pages.has(t.slot)||!web())return;
    const g={id:null,ready:false,late:false,failed:false};pages.set(t.slot,g);
    const alive=()=>pages.get(t.slot)===g;
    // Si el motor tarda, se puede escribir igual en el campo nativo mientras tanto.
    wait(1.5).then(()=>{if(alive()&&!g.ready){g.late=true;refresh();}});
    try{
      let eid=null;
      if(spare){const ready=spare;spare=null;try{eid=await ready;await loadedApi(eid);}catch(_){drop(eid);eid=null;}}
      if(!eid)eid=await makePage();
      if(!alive()){drop(eid);return;}
      g.id=eid;
      // No cambiar el campo debajo de quien está escribiendo.
      while(alive()&&g.late&&editors[t.slot].Focused())await wait(0.3);
      if(!alive())return;
      await loadPage(g,t);
      if(alive())g.ready=true;
    }catch(_){if(alive()){drop(g.id);g.id=null;g.failed=true;}}
    refresh();
    warm();
  }
  // Typing reaches the host a moment later; every action reads the page first.
  async function pull(t){
    const g=pages.get(t.slot);
    if(!g||!g.ready)return;
    let v,lost=false;try{v=await E.EvalAsync(g.id,"window.__text()");}catch(_){lost=true;}
    if(pages.get(t.slot)!==g)return;
    if(typeof v==="string"){if(v!==clean(editors[t.slot].Text()))editors[t.slot].SetText(v);return;}
    // Rune suspendió o reinició la página: nunca tomarla por vacía, se rehace con el texto del editor.
    if(lost||v===null){closePage(t.slot);refresh();}
  }
  if(E&&E.Message)E.Message.Connect((eid,m)=>{
    for(const [slot,g] of pages){
      if(g.id!==eid||!g.ready||!m||typeof m.v!=="string")continue;
      if(m.v!==clean(editors[slot].Text()))editors[slot].SetText(m.v);
      const s=active(),t=s&&s.tabs[s.index];
      if(m.k==="save"&&t&&t.slot===slot)save(s);
      return;
    }
  });
  const current=()=>{
    const s=get("Sessions").Routed();
    if(!s || !s.id || !s.directory || s.serverId!=="local" || get("Servers").Current()!=="local") return null;
    return JSON.stringify([s.id,s.directory]);
  };
  const active=()=>states.get(current());
  const stateFor=key=>{
    let s=states.get(key);
    if(!s){s={tabs:[],index:0,tree:null,busy:false,confirming:false,msg:""};states.set(key,s);}
    if(!s.tree)s.tree=ws.OpenTree("");
    return s;
  };
  const changed=t=>clean(editors[t.slot].Text())!==t.initial;
  editors.forEach(ed=>ed.Changed.Connect(refresh));
  filterEd.Changed.Connect(text=>{query=text;refresh();});
  ctx.BindHotState(()=>Array.from(states,([key,s])=>[key,{tabs:s.tabs,index:s.index}]),rows=>{
    if(!Array.isArray(rows))return;
    for(const [key,data] of rows) states.set(key,{...data,busy:false,confirming:false,msg:"",tree:null});
  });
  function check(s){
    if(active()!==s) throw Error("Volvé al proyecto original.");
  }
  async function alert(title,body){
    try{await get("Dialog").AlertAsync({title,body,okLabel:"Entendido"});}catch(_){}
  }
  async function task(s,fn){
    if(active()!==s || s.busy) return;
    s.busy=true; s.msg=""; refresh();
    try{await fn();}
    catch(e){s.msg=String(e&&e.message||e);refresh();await alert("Editor Archivos",s.msg);}
    finally{s.busy=false;refresh();}
  }
  async function read(s,path){
    check(s);
    const info=await ws.StatAsync(path);
    check(s);
    if(!info || !info.exists || info.isDir || info.size>262144) throw Error("El archivo no existe o supera el límite de 256 KB.");
    const r=await ws.ReadFileAsync(path);
    check(s);
    if(!r || r.error || typeof r.text!=="string" || /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffd]|\r(?!\n)/.test(r.text) ||
       (r.text.includes("\r\n") && /(^|[^\r])\n/.test(r.text))) throw Error("Se requiere texto UTF-8 con saltos de línea uniformes.");
    return r.text;
  }
  const open=(s,path)=>task(s,async()=>{
    if(!allowedPath(path)) throw Error("Ese archivo está fuera del proyecto o su nombre no es válido.");
    let i=s.tabs.findIndex(t=>t.path.toLowerCase()===path.toLowerCase());
    if(i<0){
      const raw=await read(s,path);
      check(s);
      const slot=editors.findIndex((_,n)=>![...states.values()].some(v=>v.tabs.some(t=>t.slot===n)));
      if(slot<0) throw Error("Cerrá una pestaña del editor (máximo 12 por ventana).");
      const initial=clean(raw.replace(/^\uFEFF/,""));
      editors[slot].SetText(initial);
      if(clean(editors[slot].Text())!==initial) throw Error("El campo no admite este archivo.");
      i=s.tabs.push({path,slot,raw,initial,saved:false,mode:isMarkdown(path)?"preview":"edit",wide:false})-1;
      closePage(slot);
    }
    s.index=i;
  });
  const save=s=>task(s,async()=>{
    const t=s.tabs[s.index];
    if(!t) return;
    await pull(t);check(s);
    if(!s.tabs.includes(t) || !changed(t)) return;
    const value=clean(editors[t.slot].Text());
    if(value===t.initial){t.saved=true;return;}
    const raw=(t.raw.startsWith("\uFEFF")?"\uFEFF":"")+(t.raw.includes("\r\n")?value.replace(/\n/g,"\r\n"):value);
    if(byteLength(raw)>262144) throw Error("El archivo supera el límite de 256 KB.");
    if(await read(s,t.path)!==t.raw) throw Error("El archivo cambió fuera del editor. No se guardó: copiá tus cambios antes de reabrirlo.");
    check(s);
    const result=await ws.WriteFileAsync(t.path,raw);
    if(!result || !result.ok) throw Error("No se pudo guardar. Revisá el permiso workspace-write.");
    t.raw=raw;t.initial=value;t.saved=true;
  });
  async function closeTab(s,t){
    if(active()!==s || s.busy || s.confirming || !s.tabs.includes(t)) return;
    await pull(t);
    if(active()!==s || s.busy || s.confirming || !s.tabs.includes(t)) return;
    if(changed(t)){
      s.confirming=true;refresh();
      let discard=false;
      try{await check(s);discard=await get("Dialog").ConfirmAsync({title:"Descartar cambios",
        body:"«"+leaf(t.path)+"» tiene cambios sin guardar. Si lo cerrás, se perderán.",
        confirmLabel:"Descartar",cancelLabel:"Cancelar",destructive:true});}
      catch(e){s.msg=String(e&&e.message||e);refresh();await alert("Editor Archivos",s.msg);return;}
      finally{s.confirming=false;}
      if(!discard || active()!==s || !s.tabs.includes(t)){refresh();return;}
    }
    const pos=s.tabs.indexOf(t);
    if(pos<0)return;
    editors[t.slot].SetText("");closePage(t.slot);
    s.tabs.splice(pos,1);
    if(pos<s.index)s.index--;
    else if(pos===s.index)s.index=Math.max(0,Math.min(pos,s.tabs.length-1));
    refresh();
  }
  function setMode(s,t,mode){
    if(active()!==s || s.busy || s.confirming || !s.tabs.includes(t))return;
    if(mode==="preview"&&!isMarkdown(t.path))return;
    return task(s,async()=>{
      await pull(t);check(s);
      if(!s.tabs.includes(t))return;
      // Sin cambios pendientes, partir siempre de la versión actual del disco.
      if(!changed(t)){
        const raw=await read(s,t.path);
        if(!s.tabs.includes(t)||changed(t))return;
        if(raw!==t.raw){
          const text=clean(raw.replace(/^\uFEFF/,""));
          editors[t.slot].SetText(text);t.raw=raw;t.initial=text;
          const g=pages.get(t.slot);if(g&&g.ready)await loadPage(g,t);
        }
      }
      t.mode=mode;
    });
  }
  function toggleWide(s,t){
    if(active()!==s || s.busy || s.confirming || !s.tabs.includes(t))return;
    t.wide=!t.wide;refresh();
  }
  async function copyTab(s,t){
    if(active()!==s || s.busy || !s.tabs.includes(t))return;
    await pull(t);
    if(active()!==s || !s.tabs.includes(t))return;
    try{get("System").CopyText(editors[t.slot].Text());}
    catch(e){s.msg=String(e&&e.message||e);refresh();}
  }
  async function projectMenu(s,p){
    if(active()!==s || s.busy)return;
    let pick=null;
    try{
      pick=await get("Menu").OpenAsync({anchorKey:"project-menu",align:"end",items:[
        {id:"root",title:projectName(p.directory),detail:"Proyecto actual",checked:true,enabled:false},
        {id:"copy-root",title:"Copiar ruta del proyecto"},
        {id:"reveal-root",title:"Mostrar en el explorador"}
      ]});
    }catch(e){s.msg=String(e&&e.message||e);refresh();return;}
    if(!pick || active()!==s)return;
    try{
      if(pick==="copy-root")get("System").CopyText(p.directory);
      else if(pick==="reveal-root")get("System").Reveal(p.directory);
    }catch(e){s.msg=String(e&&e.message||e);refresh();}
  }
  async function more(s,t){
    if(active()!==s || !s.tabs.includes(t) || s.busy || s.confirming)return;
    const markdown=isMarkdown(t.path), preview=modeOf(t)==="preview";
    const items=[
      {id:"save",title:"Guardar",keys:"mod+s",enabled:changed(t)},
      {id:"copy",title:"Copiar contenido"}
    ];
    if(markdown)items.push({id:"view",title:preview?"Editar archivo":"Ver Markdown renderizado"});
    items.push({id:"close",title:"Cerrar archivo",danger:true});
    let pick=null;
    try{pick=await get("Menu").OpenAsync({anchorKey:"more-"+t.slot,align:"end",items});}
    catch(e){s.msg=String(e&&e.message||e);refresh();return;}
    if(!pick || active()!==s || !s.tabs.includes(t) || s.busy || s.confirming)return;
    if(pick==="save")return save(s);
    if(pick==="copy")return copyTab(s,t);
    if(pick==="view" && markdown)return setMode(s,t,preview?"edit":"preview");
    if(pick==="close")return closeTab(s,t);
  }
  ctx.AddCommand({id:"open",title:"Abrir Editor Archivos",slash:{name:"editor"},run:()=>layout.OpenPanel(id)});
  ctx.AddCommand({id:"save",title:"Guardar en Editor Archivos",bind:"mod+s",editable:true,
    run:()=>{
      const s=active(),t=s&&s.tabs[s.index];
      if(t && !s.busy && (editors[t.slot].Focused()||changed(t)) &&
         layout.PanelState(id,get("Sessions").Routed().id)==="visible") return save(s);
    }});
  ctx.AddPanel({id,title:"Editor Archivos",icon:"files",description:"Archivos del proyecto con edición manual y vista Markdown.",width:960,wide:true,launcher:true,render(_,p){
    const key=current();
    if(!key || key!==JSON.stringify([p.sessionId,p.directory])){
      return ui.col({center:true,grow:1,w:"full",h:"full",fill:ui.hex("#000000")},[ui.icon("files",{size:24,color:"text-weaker"}),ui.text("Abrí una sesión local para editar.",{size:13,color:"text-weak"})]);
    }
    if(!spare)Promise.resolve().then(warm);
    const s=stateFor(key),t=s.tabs[s.index],dirty=!!t&&changed(t),markdown=!!t&&isMarkdown(t.path),mode=t?modeOf(t):"edit",preview=markdown&&mode==="preview";
    const black=ui.hex("#000000"),panel=ui.hex("#0E0E0E"),line=ui.hex("#242424"),buttonHover=ui.hex("#1A1A1A"),toolInk=ui.hex("#707070");
    const side=layout.PanelSidebar()||{},atEnd=side.side==="end",opened=!t||side.opened!==false;
    const act=fn=>()=>{
      if(active()!==s || s.busy || s.confirming)return;
      const pending=fn();
      if(!pending || typeof pending.then!=="function")refresh();
      return pending;
    };
    const name=projectName(p.directory);
    const projectRow=ui.row({key:"project",align:"center",gap:8,pl:atEnd?16:53,pr:atEnd?53:16,h:48,w:"full",fill:black},[
      ui.text(name,{size:13,weight:"semibold",color:"text-strong",truncate:true,grow:1}),
      ui.row({key:"project-menu",role:"button",label:"Proyecto "+name,center:true,gap:10,w:48,h:28,radius:6,fill:black,border:line,borderWidth:1,hover:buttonHover,
        onPress:()=>{if(active()!==s||s.busy)return;return projectMenu(s,p);}},[
        ui.icon("project",{size:16}),
        ui.icon("chevron",{size:11,color:"text-weak"})
      ])
    ]);
    const sidebar=ui.col({key:"explorer",w:"full",h:"full",minH:0,fill:black},[
      opened?projectRow:null,
      ui.col({key:"filter-wrap",px:1,pb:4,w:"full"},[
        ui.field({key:"filter",editor:filterEd,variant:"filter",placeholder:"Filtrar archivos",w:"full",
          onSubmit:()=>{
            const q=filterEd.Text();
            if(!q || s.busy)return;
            const hit=s.tree.Find(q).find(allowedPath);
            if(hit)return open(s,hit);
          }})
      ]),
      ui.fileTree({key:"workspace-tree",tree:s.tree,filter:query||undefined,
        selectedPath:t?t.path:undefined,highlightedPath:t?t.path:undefined,grow:1,w:"full",minH:0,
        onSelect:e=>{
          if(active()!==s || s.busy)return;
          const hit=e&&e.path;
          if(hit)return open(s,hit);
        }})
    ].filter(Boolean));
    let main;
    if(!t){
      main=ui.col({key:"empty",grow:1,w:"full",h:"full",fill:panel,align:"center",pt:24,gap:0},[
        ui.icon("folder",{size:32,color:"text-weaker"}),
        ui.col({key:"empty-copy",align:"center",gap:5,pt:8},[
          ui.text("Abrir archivo",{size:14,weight:"semibold",color:"text-strong",textAlign:"center"}),
          ui.text("Selecciona un archivo para abrir",{size:13,color:"text-weak",textAlign:"center"})
        ])
      ]);
    }else{
      const children=[];
      // Con la barra oculta, el visor nativo muestra el proyecto arriba del archivo.
      if(!opened)children.push(ui.frame({key:"project-bar",w:"full",borderSides:{top:0,right:0,bottom:1,left:0},border:line},[projectRow]));
      if(s.tabs.length>1){
        children.push(ui.row({key:"open-tabs",align:"center",gap:2,px:8,pt:5,w:"full"},s.tabs.map((tab,i)=>{
          const selected=tab===t,bad=changed(tab),label=leaf(tab.path);
          const parts=[ui.text(label,{size:12,color:selected?"text-strong":"text-muted",weight:selected?"medium":"regular",truncate:true,maxW:160})];
          if(bad)parts.push(ui.box({w:6,h:6,radius:3,fill:"status-warning",help:"Cambios sin guardar"}));
          parts.push(ui.iconButton({key:"tab-close-"+tab.slot,icon:"close",size:"small",label:"Cerrar "+label,help:"Cerrar",disabled:s.busy||s.confirming,onPress:()=>{if(active()!==s||s.busy||s.confirming)return;return closeTab(s,tab);}}));
          return ui.row({key:"file-tab-"+tab.slot,gap:5,align:"center",pl:10,pr:2,py:3,radius:8,fill:selected?ui.hex("#1D1D1D"):undefined,hover:buttonHover,
            onPress:()=>{if(active()!==s||i===s.index)return;const cb=act(()=>{s.index=i;});cb();pull(tab);}},parts);
        })));
      }
      const tools=[];
      const tool=(key,icon,label,onPress,extra)=>tools.push(ui.iconButton({key:key+"-"+t.slot,icon,label,help:label,color:toolInk,disabled:s.busy||s.confirming,onPress,...extra}));
      if(markdown)tool("toggle-view",preview?"edit":"eye",preview?"Editar archivo":"Ver Markdown renderizado",()=>setMode(s,t,preview?"edit":"preview"));
      if(preview)tool("toggle-wrap","wrap","Alternar ancho de lectura",()=>toggleWide(s,t),{pressed:!!t.wide});
      if(dirty)tools.push(ui.iconButton({key:"save-file",icon:"save",label:"Guardar",help:"Guardar (Ctrl+S)",color:toolInk,disabled:s.busy||s.confirming,onPress:()=>save(s)}));
      tools.push(ui.iconButton({key:"copy-"+t.slot,icon:"copy",label:"Copiar contenido",help:"Copiar contenido",color:toolInk,disabled:s.busy,onPress:()=>copyTab(s,t)}));
      tools.push(ui.iconButton({key:"more-"+t.slot,icon:"ellipsis",label:"Más acciones",help:"Más acciones",color:toolInk,disabled:s.busy||s.confirming,onPress:()=>{if(active()!==s||s.busy||s.confirming)return;return more(s,t);}}));
      children.push(ui.row({key:"file-header",align:"center",gap:8,w:"full",pl:21,pr:14,h:44},[
        ui.row({key:"file-title",align:"center",gap:8,grow:1,minW:0},[
          ui.text(t.path,{size:13,weight:"semibold",color:"text-strong",truncate:true,selectable:true}),
          dirty?ui.box({w:6,h:6,radius:3,fill:"status-warning",help:"Cambios sin guardar"}):null
        ].filter(Boolean)),
        ui.row({key:"file-tools",align:"center",gap:7},tools)
      ]));
      if(preview){
        // El visor nativo deja 12,5 % a cada lado del texto.
        const gutter=t.wide?"4%":"12.5%";
        children.push(ui.col({key:"preview-wrap",grow:1,w:"full",minH:0,px:20,pb:20},[
          ui.frame({key:"preview-card",grow:1,w:"full",minH:0,fill:black,border:line,borderWidth:1,radius:8,clip:true,scrollY:true},[
            ui.row({key:"markdown-center",w:"full",py:64},[
              ui.box({key:"markdown-left",w:gutter}),
              ui.col({key:"markdown-column",w:t.wide?"92%":"74%"},[
                ui.markdown({key:"markdown-"+t.slot,source:clean(editors[t.slot].Text()),size:14.65,lineHeight:23.5,selectable:true,w:"full"})
              ])
            ])
          ])
        ]));
      }else if(web()&&!(pages.get(t.slot)&&(pages.get(t.slot).failed||pages.get(t.slot).late&&!pages.get(t.slot).ready))){
        const g=pages.get(t.slot);
        if(!g)Promise.resolve().then(()=>ensurePage(t));
        if(g&&g.ready)children.push(ui.embed({key:"page-"+t.slot,embed:g.id,label:"Contenido de "+t.path,grow:1,w:"full",minH:140}));
        else{
          // Mientras carga, el texto ya se ve en su lugar definitivo.
          const rows=clean(editors[t.slot].Text()).split("\n"),num=22.4+7.8*Math.max(2,String(rows.length).length);
          children.push(ui.col({key:"page-wait",grow:1,w:"full",minH:0,clip:true},rows.slice(0,Math.ceil(p.height/24)).map((r,i)=>
            ui.row({key:"wait-"+i,w:"full",align:"start",gap:16,pr:14,shrink:false},[
              ui.text(String(i+1),{w:num,mono:true,size:13,lineHeight:24,color:ui.hex("#8F8F8F"),textAlign:"right"}),
              ui.text(r.slice(0,1500)||" ",{grow:1,minW:0,mono:true,size:13,lineHeight:24,color:ui.hex("#FFFFFF"),wrap:true})
            ]))));
        }
      }else{
        const reserved=44+(opened?0:49)+(s.tabs.length>1?36:0);
        children.push(ui.col({key:"editor-wrap",grow:1,w:"full",minH:140,pl:21,pr:14},[
          ui.field({key:"body"+t.slot,editor:editors[t.slot],label:"Contenido de "+t.path,multiline:true,mono:true,lineNumbers:true,variant:"bare",
            w:"full",h:Math.max(140,p.height-reserved-14),onSubmit:()=>save(s)})
        ]));
      }
      main=ui.col({key:"file-view",grow:1,w:"full",h:"full",fill:panel},children);
    }
    return ui.panelSidebar({key:"editor-frame",id,width:256,minWidth:200,maxWidth:Math.min(480,Math.round(p.width*0.6)),locked:!t,w:p.width,h:p.height}, [sidebar,main]);
  }});
});
