'use strict';
const layout=typeof journalLayout==='undefined' ? require('./layout.cjs') : journalLayout;

// Only exact, standalone machine lines. Personal comments, pasted HTML,
// examples in fenced code and everything outside the daily notes stay visible.
const instructions = new Set([
  '可在这里粘贴入场/离场截图；事后补图请注明。',
  '不指定订单号的速记写在这里；指定订单号会写到当天对应交易下。',
  '可留空。'
]);
const technical = /^mt4-journal:(?:auto:(?:start|end)|trade:\d+:(?:auto:(?:start|end)|end)|(?:h1-review|close-shot):[\w-]+:\d+:\d+|frame:[\w-]+:\d+:(?:H1|H4|D1):\d+|imported:\.obsidian\/mt4-trade-journal-backups\/[^<>\r\n]+\.md|legacy-link:[^<>\r\n]+\.md|migrated:v2)$/;
function generatedLine(line) {
  const m=/^ {0,3}<!--[ \t]+([^<>\r\n]+?)[ \t]+-->[ \t]*$/.exec(line);
  return !!m && (instructions.has(m[1]) || technical.test(m[1]));
}
function hiddenRegions(doc,visit) {
  const ranges=[];
  let fence=null, hasStart=false, hasEnd=false, region=null;
  for (let n=1;n<=doc.lines;n++) {
    const line=doc.line(n), text=line.text;
    const mark=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(text);
    if (fence) {
      if (mark && mark[1][0]===fence[0] && mark[1].length>=fence.length && !mark[2].trim()) fence=null;
      continue;
    }
    if (mark) { fence=mark[1]; region=null; continue; }
    if (visit) visit(line);
    if (generatedLine(text)) {
      if (text.includes('mt4-journal:auto:start')) hasStart=true;
      if (text.includes('mt4-journal:auto:end')) hasEnd=true;
      if (region) region.to=line.to;
      else { region={from:line.from,to:line.to}; ranges.push(region); }
    } else if (region && !text && n<doc.lines && /:end -->$/.test(doc.lineAt(region.to).text) && !doc.line(n+1).text) {
      // Older versions left two blank lines per order before the diary footer.
      let next=n+1;
      while (next<=doc.lines && !doc.line(next).text) next++;
      if (next<=doc.lines && doc.line(next).text==='## 盘中速记') {
        region.to=doc.line(next-2).to;
        n=next-2;
      }
      region=null;
    } else if (region && !text && n<doc.lines && doc.line(n+1).text) {
      // One template gap after a hidden line. Leave the blank *before* it
      // editable, especially under the two free-form headings.
      const previous=doc.lineAt(region.from).number-1;
      if (previous>0 && doc.line(previous).text==='') region.to=line.to;
      region=null;
    } else region=null;
  }
  return hasStart && hasEnd ? ranges : [];
}
function presentation(doc,widgets,headings) {
  let summary=false,plan=null;
  const identifiers=[];
  const regions=hiddenRegions(doc,line=>{
    if (line.text==='<!-- mt4-journal:auto:start -->') summary=true;
    if (line.text==='<!-- mt4-journal:auto:end -->') summary=false;
    if (line.text.startsWith('## ')) {
      const cls=layout.headingClass(line.text.slice(3));
      if (cls) headings.push({from:line.from,cls});
    }
    if(line.text.startsWith('### ')){
      const match=layout.planHeading.exec(line.text.slice(4).trim());
      const title=line.number+2<=doc.lines?doc.line(line.number+2).text.trim():'';
      plan=match&&title.startsWith('> [!note] ')&&layout.planTitle.test(title.slice(10))?{id:match[1],line}:null;
    }
    if(plan&&line.text==='<!-- mt4-plan-'+plan.id+' -->'){
      identifiers.push({from:plan.line.from+'### 开仓计划'.length,to:plan.line.to,inline:true},
        {from:line.from,to:line.to});
      headings.push({from:plan.line.from,cls:'mt4-p-heading'});
      plan=null;
    }
    if (summary && line.text.startsWith('今日已实现净盈亏：')) {
      const data=layout.parseFacts([line.text]);
      if (data) widgets.push({from:line.from,to:line.to,data});
    }
    const order=/^<!-- mt4-journal:trade:(\d+):auto:start -->$/.exec(line.text);
    if (!order) return;
    const rows=[];
    for (let n=line.number+1;n<=doc.lines && rows.length<4;n++) {
      const row=doc.line(n);
      if (!row.text.trim()) break;
      rows.push(row.text);
    }
    const data=layout.parseFacts(rows);
    if (data?.kind==='trade') widgets.push({from:doc.line(line.number+1).from,to:doc.line(line.number+rows.length).to,ticket:order[1],data});
  });
  return regions.length?regions.concat(identifiers):regions;
}
// CodeMirror copies document text, including comments hidden by decorations.
// Filter exact machine lines only in a marked Live Preview journal. Preserve
// user comments, code samples and the original line endings of retained text.
function reviewClipboard(text,state,field) {
  if (!text.includes('mt4-journal:')) return text;
  const {path,regions}=state.field(field);
  if (!path || !regions.length) return text;
  let fence=null;
  function inCode(line) {
    const mark=/^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1][0]===fence[0] && mark[1].length>=fence.length && !mark[2].trim()) fence=null;
      return true;
    }
    if (mark) fence=mark[1];
    return !!mark;
  }
  const first=state.doc.lineAt(state.selection.main.from).number;
  for (let n=1;n<first;n++) inCode(state.doc.line(n).text);
  return text.replace(/[^\r\n]*(?:\r\n|\n|\r|$)/g,part=>{
    const line=part.replace(/[\r\n]+$/,'');
    return !inCode(line) && line.includes('mt4-journal:') && generatedLine(line) ? '' : part;
  });
}
function makeEditorExtension({StateField,EditorState,EditorView,Decoration,WidgetType,ViewPlugin,editorInfoField,editorLivePreviewField,isJournal,planOptions,tagOptions}) {
  class FactWidget extends (WidgetType || class {}) {
    constructor(data,path,ticket) { super(); this.data=data; this.path=path; this.ticket=ticket; }
    eq(other) { return this.path===other.path && this.ticket===other.ticket && JSON.stringify(this.data)===JSON.stringify(other.data); }
    toDOM(view) { return layout.renderFacts(view.dom.ownerDocument,this.data,this.path.slice(-13,-3),this.ticket && tagOptions?.(this.path,this.ticket,this.data)); }
  }
  const locate=state=>{
    if (!state.field(editorLivePreviewField,false)) return '';
    const path=state.field(editorInfoField,false)?.file?.path;
    return path && isJournal(path) ? path : '';
  };
  const build=(state,path)=>{
    const widgets=[],headings=[];
    const regions=path ? presentation(state.doc,widgets,headings) : [];
    const blocks=regions.map(({from,to,inline})=>Decoration.replace({block:!inline}).range(from,to));
    if (regions.length && WidgetType) {
      for (const {from,to,data,ticket} of widgets) {
        blocks.push(Decoration.replace({block:true,widget:new FactWidget(data,path,ticket)}).range(from,to));
        regions.push({from,to});
      }
    }
    const atomic=Decoration.set(blocks,true);
    const titles=regions.length && Decoration.line ? headings.map(({from,cls})=>Decoration.line({class:cls}).range(from)) : [];
    return {path,regions,atomic,marks:titles.length ? Decoration.set([...blocks,...titles],true) : atomic};
  };
  const field=StateField.define({
    create:state=>build(state,locate(state)),
    update(value,tr) {
      const path=locate(tr.state);
      return value.path===path && (!path || !tr.docChanged) ? value : build(tr.state,path);
    },
    provide:self=>[
      EditorView.decorations.from(self,value=>value.marks),
      EditorView.atomicRanges.of(view=>view.state.field(self).atomic)
    ]
  });
  const clipboard=[];
  for (const facet of [EditorView?.clipboardOutputFilter,EditorView?.clipboardInputFilter]) {
    if (facet) clipboard.push(facet.of((text,state)=>reviewClipboard(text,state,field)));
  }
  // Atomic regions make arrow keys skip hidden text. Don't let a single
  // Backspace/Delete silently erase the marker that bounds the next order.
  const guard=EditorState.changeFilter.of(tr=>{
    if (!tr.docChanged || !tr.isUserEvent('delete') || !tr.startState.selection.main.empty) return true;
    const {regions}=tr.startState.field(field);
    if (!regions.length) return true;
    let safe=true;
    tr.changes.iterChangedRanges((from,to)=>{
      if (regions.some(r=>from<=r.to && to>=r.from)) safe=false;
    });
    return safe;
  });
  // A visual selection can begin or end on a hidden line. Trim that edge
  // before cutting or replacing, retaining both the comment and its newline.
  // Never delete the selected text if its replacement cannot be inserted.
  if (EditorState.transactionFilter) clipboard.push(EditorState.transactionFilter.of(tr=>{
    const state=tr.startState;
    if (!tr.docChanged || state.selection.main.empty ||
        !(tr.isUserEvent('delete') || tr.isUserEvent('input') || tr.isUserEvent('move'))) return tr;
    const {regions}=state.field(field);
    if (!regions.length) return tr;
    let count=0,edit,blocked=false;
    tr.changes.iterChanges((from,to,fromB,toB,insert)=>{
      count++;
      if (from===to) return;
      let a=from,b=to;
      for (const region of regions) {
        const left=Math.max(0,region.from-1),right=Math.min(state.doc.length,region.to+1);
        if (to<=left || from>=right) continue;
        if (from>=left || !state.doc.sliceString(from,left).trim()) a=Math.max(a,right);
        else if (to<=right || !state.doc.sliceString(right,to).trim()) b=Math.min(b,left);
        else blocked=true;
      }
      if (a!==from || b!==to) edit={from:a,to:b,insert};
    });
    if (blocked) return [];
    if (!edit) return tr;
    if (edit.from>=edit.to || count!==1 || state.selection.ranges.length!==1) return [];
    return {changes:edit,selection:{anchor:edit.from+edit.insert.length},scrollIntoView:tr.scrollIntoView,
      userEvent:tr.isUserEvent('input.paste')?'input.paste':tr.isUserEvent('delete.cut')?'delete.cut':
        tr.isUserEvent('delete')?'delete':'input'};
  }));
  if(!ViewPlugin)return [field,guard,...clipboard];
  // Obsidian creates the live callout widget after the Markdown postprocessor
  // has run. Only watch the editor displaying this account's marked plan.
  const plans=ViewPlugin.fromClass(class {
    constructor(view){
      this.view=view;
      this.win=view.dom.ownerDocument.defaultView;
      this.update(view);
    }
    update({state}){
      const hasPlan=state.field(field).regions.some(r=>r.inline);
      if(!hasPlan){this.destroy();return}
      if(this.observer)return;
      const enqueue=()=>{
        if(this.frame)return;
        this.frame=this.win.requestAnimationFrame(()=>{
          this.frame=0;
          if(!this.observer)return;
          for(const box of this.view.contentDOM.querySelectorAll('.callout[data-callout="note"]')){
            if(!box.closest('.internal-embed'))layout.stylePlan(box,data=>planOptions?.(this.view.state.field(field).path,data));
          }
        });
      };
      this.observer=new this.win.MutationObserver(enqueue);
      this.observer.observe(this.view.contentDOM,{subtree:true,childList:true});
      enqueue();
    }
    destroy(){
      this.observer?.disconnect();this.observer=null;
      if(this.frame)this.win.cancelAnimationFrame(this.frame);
      this.frame=0;
    }
  });
  return [field,guard,plans,...clipboard];
}
module.exports={generatedLine,hiddenRegions,presentation,makeEditorExtension};
