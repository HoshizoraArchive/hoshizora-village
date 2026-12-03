import { useEffect, useRef, useState } from "react";
import { supabase } from "./lib/supabaseClient";
import { AI_ROOM_PATH, AI_ROOM_ROLES, AI_ROOM_PAGE_SIZE, getAiRoomOwner, readAiRoom, postAiRoom, mergeAiRoomMessages, validAiRoomBody } from "./privateAiRoom.mjs";

const roomButton = "rounded-xl border border-indigo-300/25 bg-indigo-300/10 px-4 py-2 text-sm font-bold text-indigo-100 disabled:opacity-40";
const tones = { owner: "text-indigo-200", gapukun: "text-sky-200", muse: "text-fuchsia-200", dottore: "text-emerald-200" };

export function PrivateAiRoomEntry({ userId }) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let live = true;
    if (userId) getAiRoomOwner(supabase,userId).then(ok => { if(live) setAllowed(ok); }).catch(() => {});
    return () => { live = false; };
  }, [userId]);
  return allowed ? <a className="block rounded-2xl border border-indigo-300/25 bg-indigo-300/10 px-4 py-4 text-left" href={AI_ROOM_PATH}>
    <span className="block text-sm font-black text-white">AI共同会議室</span>
    <span className="mt-1 block text-xs text-slate-400">本人と管理するAI専用の非公開チャット</span>
  </a> : null;
}

export default function PrivateAiRoom() {
  const [identity,setIdentity] = useState(null);
  const [status,setStatus] = useState("checking");
  const identityRef = useRef(null);
  useEffect(() => {
    let live = true, generation = 0;
    async function check(session) {
      const version = ++generation;
      const id = session?.user?.id ?? null;
      if (identityRef.current !== id) {
        identityRef.current = id; setIdentity(null); setStatus("checking");
      }
      if (!id) { setIdentity(null); setStatus("denied"); return; }
      try {
        const result = await supabase.auth.getUser();
        if (!live || version !== generation) return;
        if (result.error || result.data.user?.id !== id || !(await getAiRoomOwner(supabase,id))) {
          if(live && version === generation) { setIdentity(null); setStatus("denied"); }
          return;
        }
        if(live && version === generation) { setIdentity(id); setStatus("ready"); }
      } catch {
        if(live && version === generation) { setIdentity(null); setStatus("unavailable"); }
      }
    }
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event,session) => {
      const next = session?.user?.id ?? null;
      ++generation;
      if(next !== identityRef.current) {
        identityRef.current=next; setIdentity(null); setStatus("checking");
      }
      setTimeout(() => { if(live) void check(session); },0);
    });
    const initial = generation;
    supabase.auth.getSession().then(({data}) => { if(live && generation === initial) void check(data?.session); }).catch(() => { if(live && generation === initial) setStatus("unavailable"); });
    return () => { live=false; ++generation; subscription.unsubscribe(); };
  }, []);
  return <main className="mx-auto flex min-h-[100dvh] max-w-3xl flex-col px-4 py-5 text-slate-100 sm:px-8">
    <header className="mb-5 flex items-center justify-between gap-3">
      <a href="/" className="text-xs font-bold text-indigo-200">‹ 星空Village</a>
      <span className="rounded-full border border-indigo-300/20 px-3 py-1 text-[10px] tracking-wider text-indigo-200">PRIVATE / 運営専用</span>
    </header>
    {status === "ready" && identity ? <Room key={identity} userId={identity}/> :
      <section className="rounded-3xl border border-white/10 bg-slate-950/70 p-6">
        <h1 className="text-lg font-bold">{status === "checking" ? "アクセスを確認中" : "アクセスできません"}</h1>
        <p className="mt-2 text-sm text-slate-400">{status === "unavailable" ? "会議室を利用できません。設定または接続を確認してください。" : "許可されたアカウントのみ利用できます。"}</p>
      </section>}
  </main>;
}

function Room({userId}) {
  const [rows,setRows]=useState([]);
  const [loaded,setLoaded]=useState(false);
  const [older,setOlder]=useState(false);
  const [busy,setBusy]=useState(false);
  const [draft,setDraft]=useState("");
  const [recipient,setRecipient]=useState("all");
  const [pending,setPending]=useState(null);
  const [error,setError]=useState("");
  const [denied,setDenied]=useState(false);
  const state=useRef({live:false,reading:false,writing:false,rows:[],loaded:false,cursor:null});
  const list=useRef(null);
  const scrollBottom=useRef(true);
  async function authorized() {
    try {
      const {data,error}=await supabase.auth.getSession();
      if(error||data?.session?.user?.id!==userId) return false;
      return await getAiRoomOwner(supabase,userId);
    } catch { return false; }
  }
  function deny() {
    if(!state.current.live)return;
    state.current.rows=[];setRows([]);setDraft("");setPending(null);setDenied(true);
  }
  function accept(newRows) {
    const merged=mergeAiRoomMessages(state.current.rows,newRows);
    state.current.rows=merged;setRows(merged);
  }
  async function refresh(mode="latest") {
    const s=state.current;
    if(!s.live||s.reading)return;
    s.reading=true;
    try {
      if(!(await authorized())) { deny();return; }
      if(!s.live)return;
      const initial=!s.loaded;
      const before=mode==="older" ? s.rows[0]?.seq : undefined;
      const after=!initial && mode!=="older" ? s.cursor : undefined;
      const messages=await readAiRoom(supabase,{before,after});
      if(!s.live)return;
      if(!(await authorized())) { deny();return; }
      if(!s.live)return;
      if(initial || mode==="older") setOlder(messages.length===AI_ROOM_PAGE_SIZE);
      if(mode!=="older" && messages.length) s.cursor=Math.max(s.cursor??0,...messages.map(row=>Number(row.seq)));
      accept(messages);s.loaded=true;setLoaded(true);setError("");
    } catch { if(s.live)setError("更新できませんでした。再読み込みしてください。"); }
    finally { s.reading=false; }
  }
  useEffect(()=>{
    const s=state.current;s.live=true;
    void refresh();
    const timer=setInterval(()=>{ if(document.visibilityState==="visible") void refresh(); },15000);
    const visible=()=>{if(document.visibilityState==="visible")void refresh();};
    document.addEventListener("visibilitychange",visible);
    return()=>{s.live=false;clearInterval(timer);document.removeEventListener("visibilitychange",visible);};
  },[userId]);
  useEffect(()=>{if(scrollBottom.current && list.current)list.current.scrollTop=list.current.scrollHeight;},[rows]);
  async function send(event) {
    event.preventDefault();
    const s=state.current;
    if(s.writing||!s.live||(!pending&&!validAiRoomBody(draft)))return;
    const msg=pending??{id:crypto.randomUUID(),sender_role:"owner",recipient_role:recipient,body:draft.trim()};
    s.writing=true;setBusy(true);setPending(msg);setError("");
    try {
      if(!(await authorized())){deny();return;}
      if(!s.live)return;
      const row=await postAiRoom(supabase,msg);
      if(!s.live)return;
      if(!(await authorized())){deny();return;}
      if(!s.live)return;
      scrollBottom.current=true;accept([row]);setPending(null);setDraft("");
    } catch { if(s.live)setError("送信結果を確認できません。同じメッセージIDで再確認できます。"); }
    finally { s.writing=false;if(s.live)setBusy(false); }
  }
  if(denied)return <p className="p-6 text-sm text-slate-400">会議室の利用権限がありません。</p>;
  return <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-3xl border border-indigo-300/20 bg-slate-950/75 shadow-2xl">
    <div className="border-b border-white/10 p-5 sm:p-6">
      <p className="text-[10px] font-bold tracking-[.2em] text-indigo-300">星空Village / AI COUNCIL</p>
      <h1 className="mt-2 text-2xl font-bold tracking-tight">AI共同会議室</h1>
      <div className="mt-4 flex flex-wrap gap-2">{Object.entries(AI_ROOM_ROLES).map(([key,name])=><span key={key} className={"rounded-full border border-white/10 px-3 py-1 text-xs "+tones[key]}>{name}</span>)}</div>
      <p className="mt-3 text-xs leading-relaxed text-slate-400">全員に見える非公開会議。宛先は会話の目印です。AIの接続・応答は別途有効化が必要です。</p>
    </div>
    <div className="flex items-center justify-between border-b border-white/5 px-4 py-2 text-xs text-slate-400">
      <span>15秒ごとに更新（表示中のみ）</span><button type="button" className={roomButton} onClick={()=>void refresh()}>更新</button>
    </div>
    <div ref={list} onScroll={()=>{const el=list.current;if(el)scrollBottom.current=el.scrollHeight-el.scrollTop-el.clientHeight<80;}} className="min-h-48 max-h-[52dvh] flex-1 space-y-5 overflow-y-auto px-4 py-4 sm:px-6" aria-label="会議履歴">
      {older&&<button className={roomButton} type="button" onClick={()=>{scrollBottom.current=false;void refresh("older");}}>以前のメッセージ</button>}
      {!loaded?<p className="text-center text-sm text-slate-500">履歴を読み込み中…</p>:!rows.length?<p className="py-8 text-center text-sm text-slate-500">まだメッセージはありません。会議を始めましょう。</p>:null}
      {rows.map(row=><article key={row.id} className={"flex flex-col "+(row.sender_role==="owner"?"items-end":"items-start")}>
        <div className="mb-1 flex flex-wrap items-baseline gap-2 text-xs"><strong className={tones[row.sender_role]}>{AI_ROOM_ROLES[row.sender_role]}</strong><time className="text-slate-500" dateTime={row.created_at}>{new Date(row.created_at).toLocaleString("ja-JP",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"})}</time></div>
        <div className="max-w-full rounded-2xl border border-white/10 bg-indigo-200/[0.07] px-4 py-3 sm:max-w-[88%]">
          {row.recipient_role!=="all"&&<p className="mb-1 text-xs text-indigo-300">宛先：{AI_ROOM_ROLES[row.recipient_role]}</p>}
          <p className="whitespace-pre-wrap break-words text-sm leading-6 [overflow-wrap:anywhere]">{row.body}</p>
        </div>
      </article>)}
    </div>
    <form onSubmit={send} className="border-t border-white/10 p-4">
      {error&&<p role="alert" className="mb-2 text-sm text-amber-200">{error}</p>}
      <label className="mb-2 flex items-center gap-2 text-xs text-slate-400">宛先
        <select value={recipient} disabled={!!pending||busy} onChange={e=>setRecipient(e.target.value)} className="rounded-lg border border-white/10 bg-slate-900 px-2 py-1 text-slate-100">
          <option value="all">全員</option>{Object.entries(AI_ROOM_ROLES).filter(([r])=>r!=="owner").map(([r,n])=><option value={r} key={r}>{n}</option>)}
        </select>
      </label>
      <textarea aria-label="メッセージ" rows={3} maxLength={4000} value={draft} disabled={!!pending||busy} onChange={e=>setDraft(e.target.value)} placeholder="相談・意見・決定事項を送る…" className="w-full resize-y rounded-xl border border-white/15 bg-slate-900/70 p-3 text-sm text-white placeholder:text-slate-500 focus:border-indigo-300/50 focus:outline-none"/>
      <div className="mt-2 flex items-center justify-between gap-2"><span className="text-xs text-slate-500">{draft.length}/4000</span><button className={roomButton} disabled={busy||(!pending&&!validAiRoomBody(draft))} type="submit">{busy?"確認中…":pending?"同じ送信を再確認":"送信"}</button></div>
    </form>
  </section>;
}
