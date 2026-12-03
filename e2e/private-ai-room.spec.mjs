import { test, expect } from "@playwright/test";

const ID="11111111-1111-4111-8111-111111111111";
const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
function session(){
  const now=Math.floor(Date.now()/1000);
  const user={id:ID,aud:"authenticated",role:"authenticated",email:"room@example.invalid",app_metadata:{provider:"email"},user_metadata:{},created_at:"2026-08-03T00:00:00Z"};
  return {access_token:encode({alg:"none",typ:"JWT"})+"."+encode({sub:ID,aud:"authenticated",exp:now+3600})+".test",refresh_token:"test-refresh",expires_at:now+3600,expires_in:3600,token_type:"bearer",user};
}
async function mockRoom(page,{signedIn=true,allowed=false,initialMessages=null,failOwnerAfterWrite=false,rejectFirst=false}={}){
  const current=session(), messages=initialMessages??[{id:"22222222-2222-4222-8222-222222222222",seq:1,sender_role:"dottore",recipient_role:"gapukun",body:"合成テストの相談",created_at:"2026-12-03T00:00:00Z"}];
  let reads=0,writes=0,failOwner=false;
  if(signedIn) await page.addInitScript(s=>localStorage.setItem("sb-127-auth-token",JSON.stringify(s)),current);
  await page.route("**/__supabase/**",async route=>{
    const req=route.request(),url=new URL(req.url());
    const json=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body),headers:{"access-control-allow-origin":"*"}});
    if(req.method()==="OPTIONS")return route.fulfill({status:204});
    if(url.pathname.includes("/auth/v1/user"))return json(signedIn?current.user:{message:"unauthorized"},signedIn?200:401);
    if(url.pathname.includes("/auth/v1/token"))return json(current);
    if(url.pathname.endsWith("/ai_room_owner")){ if(failOwner)return json({message:"test authorization lookup error"},400); return json(allowed?[{user_id:ID}]:[]); }
    if(url.pathname.endsWith("/ai_room_messages")){
      if(req.method()==="POST"){
        writes++;
        if(rejectFirst&&writes===1)return json({code:"23514",message:"constraint rejection"},400);
        const input=req.postDataJSON();
        const saved={...input,seq:messages.length+1,created_at:"2026-12-03T00:01:00Z"};
        messages.push(saved);
        if(failOwnerAfterWrite)failOwner=true;
        return json(saved,201);
      }
      reads++;
      const room=url.searchParams.get("room"),id=url.searchParams.get("id"),seq=url.searchParams.get("seq"),order=url.searchParams.get("order"),limit=Number(url.searchParams.get("limit")||60);
      if(id?.startsWith("eq."))return json(messages.filter(row=>row.id===id.slice(3)));
      return json(messages.filter(row=>!room||room==="eq."+(row.room??"general")).filter(row=>!seq||(seq.startsWith("gt.")?row.seq>Number(seq.slice(3)):row.seq<Number(seq.slice(3)))).sort((a,b)=>order?.includes("asc")?a.seq-b.seq:b.seq-a.seq).slice(0,limit));
    }
    return json([]);
  });
  return {reads:()=>reads,writes:()=>writes,append:rows=>messages.push(...rows),restoreOwner:()=>{failOwner=false;}};
}
test("guest cannot read private room",async({page})=>{
  const calls=await mockRoom(page,{signedIn:false});
  await page.goto("/admin/ai-room");
  await expect(page.getByRole("heading",{name:"アクセスできません"})).toBeVisible();
  expect(calls.reads()).toBe(0);
});
test("authenticated nonmember cannot read or post",async({page})=>{
  const calls=await mockRoom(page,{allowed:false});
  await page.goto("/admin/ai-room");
  await expect(page.getByRole("heading",{name:"アクセスできません"})).toBeVisible();
  expect(calls.reads()).toBe(0);
  expect(calls.writes()).toBe(0);
});
test("owner reads group history and sends a directed message",async({page})=>{
  const calls=await mockRoom(page,{allowed:true});
  await page.goto("/admin/ai-room");
  await expect(page.getByRole("heading",{name:"AI共同会議室"})).toBeVisible();
  await expect(page.getByText("合成テストの相談")).toBeVisible();
  await page.getByLabel("宛先").selectOption("muse");
  await page.getByLabel("メッセージ").fill("テスト送信");
  await page.getByRole("button",{name:"送信",exact:true}).click();
  await expect(page.getByLabel("会議履歴").getByText("テスト送信",{exact:true})).toBeVisible();
  expect(calls.writes()).toBe(1);
});

test("empty room catches up 61 arriving messages in two updates",async({page})=>{
  const calls=await mockRoom(page,{allowed:true,initialMessages:[]});
  await page.goto("/admin/ai-room");
  await expect(page.getByText("まだメッセージはありません。会議を始めましょう。")).toBeVisible();
  calls.append(Array.from({length:61},(_,i)=>({id:"synthetic-"+(i+1),seq:i+1,sender_role:"dottore",recipient_role:"all",body:"発言番号 "+(i+1),created_at:"2026-12-03T00:00:00Z"})));
  await page.getByRole("button",{name:"更新",exact:true}).click();
  await expect(page.getByText("発言番号 1",{exact:true})).toBeVisible();
  await expect(page.getByText("発言番号 60",{exact:true})).toBeVisible();
  await expect(page.getByText("発言番号 61",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"更新",exact:true}).click();
  await expect(page.getByText("発言番号 61",{exact:true})).toBeVisible();
  await expect(page.getByText("発言番号 1",{exact:true})).toHaveCount(1);
});
test("committed send followed by lost authorization check is resolved after reload without duplicate",async({page})=>{
  const calls=await mockRoom(page,{allowed:true,failOwnerAfterWrite:true});
  await page.goto("/admin/ai-room");
  await expect(page.getByText("合成テストの相談")).toBeVisible();
  await page.getByLabel("メッセージ").fill("確認が途切れる送信");
  await page.getByRole("button",{name:"送信",exact:true}).click();
  await expect(page.getByRole("heading",{name:"アクセスを再確認してください"})).toBeVisible();
  expect(calls.writes()).toBe(1);
  await expect(page.getByText("合成テストの相談")).toHaveCount(0);
  calls.restoreOwner();
  await page.reload();
  await expect(page.getByRole("button",{name:"同じ送信を再確認"})).toBeEnabled();
  await page.getByRole("button",{name:"同じ送信を再確認"}).click();
  await expect(page.getByText("確認が途切れる送信",{exact:true})).toHaveCount(1);
  await expect(page.getByRole("button",{name:"送信",exact:true})).toBeVisible();
  expect(calls.writes()).toBe(1);
});


test("definite first-send rejection releases pending ID and permits a different draft",async({page})=>{
  const calls=await mockRoom(page,{allowed:true,rejectFirst:true});
  await page.goto("/admin/ai-room");
  await expect(page.getByText("合成テストの相談")).toBeVisible();
  await page.getByLabel("メッセージ").fill("拒否される送信");
  await page.getByRole("button",{name:"送信",exact:true}).click();
  await expect(page.getByRole("alert")).toContainText("送信が拒否されました");
  await expect(page.getByRole("button",{name:"同じ送信を再確認"})).toHaveCount(0);
  await page.getByLabel("メッセージ").fill("修正した送信");
  await page.getByRole("button",{name:"送信",exact:true}).click();
  await expect(page.getByLabel("会議履歴").getByText("修正した送信",{exact:true})).toBeVisible();
  expect(calls.writes()).toBe(2);
});

test("five rooms have separate histories and directed messages stay in their room",async({page})=>{
  const calls=await mockRoom(page,{allowed:true,initialMessages:[
    {id:"22222222-2222-4222-8222-222222222222",seq:1,sender_role:"dottore",recipient_role:"all",body:"総合だけの発言",created_at:"2026-12-03T00:00:00Z",room:"general"},
    {id:"33333333-3333-4333-8333-333333333333",seq:2,sender_role:"muse",recipient_role:"all",body:"チケットだけの発言",created_at:"2026-12-03T00:00:00Z",room:"tickets"}
  ]});
  await page.goto("/admin/ai-room");
  await expect(page.getByText("総合だけの発言")).toBeVisible();
  await expect(page.getByText("チケットだけの発言")).toHaveCount(0);
  await page.getByRole("button",{name:"星空チケット",exact:true}).click();
  await expect(page.getByText("チケットだけの発言")).toBeVisible();
  await expect(page.getByText("総合だけの発言")).toHaveCount(0);
  await page.getByLabel("宛先").selectOption("muse");
  await page.getByLabel("メッセージ").fill("チケットの返信");
  await page.getByRole("button",{name:"送信",exact:true}).click();
  await expect(page.getByText("チケットの返信",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"星空Village RPG",exact:true}).click();
  await expect(page.getByText("まだメッセージはありません。会議を始めましょう。")).toBeVisible();
  await page.getByRole("button",{name:"星空Village SNS",exact:true}).click();
  await expect(page.getByText("まだメッセージはありません。会議を始めましょう。")).toBeVisible();
  await page.getByRole("button",{name:"BOOTH・収益化",exact:true}).click();
  await expect(page.getByText("まだメッセージはありません。会議を始めましょう。")).toBeVisible();
  await page.getByRole("button",{name:"総合会議室",exact:true}).click();
  await expect(page.getByText("総合だけの発言")).toBeVisible();
  await expect(page.getByText("チケットの返信",{exact:true})).toHaveCount(0);
  await page.getByRole("button",{name:"星空チケット",exact:true}).click();
  await expect(page.getByText("チケットの返信",{exact:true})).toBeVisible();
  expect(calls.writes()).toBe(1);
});
