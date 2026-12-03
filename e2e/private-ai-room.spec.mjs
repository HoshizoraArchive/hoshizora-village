import { test, expect } from "@playwright/test";

const ID="11111111-1111-4111-8111-111111111111";
const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
function session(){
  const now=Math.floor(Date.now()/1000);
  const user={id:ID,aud:"authenticated",role:"authenticated",email:"room@example.invalid",app_metadata:{provider:"email"},user_metadata:{},created_at:"2026-08-03T00:00:00Z"};
  return {access_token:encode({alg:"none",typ:"JWT"})+"."+encode({sub:ID,aud:"authenticated",exp:now+3600})+".test",refresh_token:"test-refresh",expires_at:now+3600,expires_in:3600,token_type:"bearer",user};
}
async function mockRoom(page,{signedIn=true,allowed=false}={}){
  const current=session(), messages=[{id:"22222222-2222-4222-8222-222222222222",seq:1,sender_role:"dottore",recipient_role:"gapukun",body:"合成テストの相談",created_at:"2026-12-03T00:00:00Z"}];
  let reads=0,writes=0;
  if(signedIn) await page.addInitScript(s=>localStorage.setItem("sb-127-auth-token",JSON.stringify(s)),current);
  await page.route("**/__supabase/**",async route=>{
    const req=route.request(),url=new URL(req.url());
    const json=(body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body),headers:{"access-control-allow-origin":"*"}});
    if(req.method()==="OPTIONS")return route.fulfill({status:204});
    if(url.pathname.includes("/auth/v1/user"))return json(signedIn?current.user:{message:"unauthorized"},signedIn?200:401);
    if(url.pathname.includes("/auth/v1/token"))return json(current);
    if(url.pathname.endsWith("/ai_room_owner"))return json(allowed?[{user_id:ID}]:[]);
    if(url.pathname.endsWith("/ai_room_messages")){
      if(req.method()==="POST"){
        writes++;
        const input=req.postDataJSON();
        const saved={...input,seq:messages.length+1,created_at:"2026-12-03T00:01:00Z"};
        messages.push(saved);
        return json(saved,201);
      }
      reads++;
      return json(messages);
    }
    return json([]);
  });
  return {reads:()=>reads,writes:()=>writes};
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
  await expect(page.getByText("テスト送信",{exact:true})).toBeVisible();
  expect(calls.writes()).toBe(1);
});
