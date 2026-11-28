# Private Universe V2.0 部署与验收

## 当前项目交接（2026-11-27）

此项目已经初始化。原 Netlify 站点为 `lmzlcy`，站点 ID 为 `5560fc5d-336b-4c02-9a3d-e144e73f3cf4`。站点元数据显示未关联 Git 仓库，管理页面已保存两个 Vite 公开环境变量。当前正式网址仍提供原部署。 [原站点](https://lmzlcy.netlify.app/)

Supabase 地址为 `https://uqjwhovbxpszxxmxiyxz.supabase.co`。真实数据库有 1 个共同空间、2 名指定成员、9 张开启 RLS 的业务表、17 条花园策略、16 个业务触发器和 5 个仅向登录角色开放的业务 RPC。照片桶 `garden-photos` 为私有，单文件上限 20 MiB。两位成员分别显示为「淡紫」「草绿」。授权名单由 Auth UID 和空间成员表控制。

Auth 已启用邮箱验证，关闭公开注册和匿名登录。Site URL 为 `https://lmzlcy.netlify.app`，允许回跳到正式网站根路径、`http://127.0.0.1:5173/` 和 `http://localhost:5173/`。本机 `.env.local` 使用同一项目的 Publishable Key，已核实 Git 忽略该文件。

**发信接续。** 项目所有者已选择用自己的 QQ 邮箱寄送验证码。Supabase 的 SMTP 设置已保存 `smtp.qq.com`、SSL 端口 `465` 及对应发件人；**Magic link or OTP** 邮件模板也已更新为主题「一隅春天 · 入场验证码」、正文包含 `{{ .Token }}` 并重开页面回读确认。当前仅待两位指定成员分别从火漆入口发起登录并输入本人收到的数字验证码，完成首次真实邮箱登录验收。 [项目发件设置](https://supabase.com/dashboard/project/uqjwhovbxpszxxmxiyxz/auth/smtp) · [项目邮件模板](https://supabase.com/dashboard/project/uqjwhovbxpszxxmxiyxz/auth/templates/magic-link-or-otp) · [Supabase 邮件服务说明](https://supabase.com/docs/guides/auth/auth-smtp)

下列初始化步骤适用于新建或恢复环境。对现有项目优先检查数据库目录、成员和对象数量，初始化脚本只需在全新环境中执行一次。

## 1. 初始化 Supabase

1. 在 Supabase Dashboard 新建项目，等数据库可用。在 SQL Editor 运行一次 [supabase/schema.sql](supabase/schema.sql) 的完整内容。脚本建好一个空的共同空间、业务表、RLS、私有照片桶 `garden-photos` 和私有 Realtime Broadcast 策略。Broadcast 由数据库触发器发出，使用 Supabase 的 `realtime.send()`。该实现无需给业务表打开 Postgres Changes publication。 [Supabase Broadcast 文档](https://supabase.com/docs/guides/realtime/broadcast)
2. 打开 **Authentication → Sign In / Providers**，启用 Email，关闭 **Allow new users to sign up** 和匿名登录。到 **Authentication → Users → Add user → Create new user** 创建两个指定邮箱的用户，各用独立的随机长密码。使用控制台的 **Auto Confirm User** 预建账户，运行时每位成员仍须收到邮箱验证码才能登录。已有 Auth 用户可直接使用其 UID。 [Supabase Auth 设置](https://supabase.com/docs/guides/auth/general-configuration) · [管理端创建用户](https://supabase.com/docs/reference/javascript/auth-admin-createuser)
3. 在 SQL Editor 运行下面这段配置，把两个占位邮箱和显示名替换成实际值。淡紫、草绿各分配一人。运行后两个独立 UID 都属于同一个「一隅春天」。

```sql
do $$
declare
  purple_user uuid;
  green_user uuid;
  garden_id constant uuid := '2af21200-d120-4ebc-a649-7073b62728a4';
begin
  select id into strict purple_user from auth.users where lower(email) = lower('PURPLE_EMAIL');
  select id into strict green_user from auth.users where lower(email) = lower('GREEN_EMAIL');
  if purple_user = green_user then
    raise exception '请选择两个不同的邮箱账户';
  end if;

  insert into public.profiles (id, display_name, identity_color)
  values (purple_user, 'PURPLE_DISPLAY_NAME', 'purple'), (green_user, 'GREEN_DISPLAY_NAME', 'green')
  on conflict (id) do update set display_name = excluded.display_name;

  insert into public.space_members (space_id, user_id)
  values (garden_id, purple_user), (garden_id, green_user)
  on conflict (space_id, user_id) do nothing;
end $$;
```

4. 在 **Authentication → Email Templates → Magic Link** 编辑邮件，保留验证码变量。可填写以下正文。 [Supabase 邮箱验证码设置](https://supabase.com/docs/guides/auth/auth-email-passwordless)

```html
<h2>一隅春天 · 入场验证码</h2>
<p>把这串验证码填进花园的信封。</p>
<p><strong>{{ .Token }}</strong></p>
```

5. 在 Auth 的 SMTP 设置接入发件服务，填入服务商给出的主机、端口、发件地址和凭据。Supabase 的默认邮件服务仅向项目团队地址投递，并有较低的速率限制。普通成员邮箱需要自定义 SMTP。Site URL 填原站点网址。 [Supabase SMTP 配置](https://supabase.com/docs/guides/auth/auth-smtp)
6. 在 **Connect** 或 **Project Settings → API Keys** 找到 Project URL 和面向浏览器的 **Publishable key**，也可使用旧版 **anon** key。管理密钥和 SMTP 凭据留在 Supabase 或服务商端。 [Supabase API 密钥说明](https://supabase.com/docs/guides/api/api-keys)

## 2. 本机启动

使用 Node.js 22.12+。把项目根目录的 `.env.example` 复制为 `.env.local`，填入 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY`。邮件通过验证码登录，填妥配置后可以在本机完成双人联调。

```powershell
npm ci
npm run dev:cloud
```

打开 Vite 打印的地址。两人分别用不同的浏览器、浏览器配置文件或设备验证邮箱，避免同浏览器同地址共享登录会话。启封进入原有运镜，也可选「直接看花园」。已有会话刷新后可直接启封。

如要让暗号继续参与仪式，可设置 `VITE_OPENING_PASSPHRASE` 和可选的 `VITE_OPENING_FALLBACK`。默认备用暗号为「春天」，把 `VITE_OPENING_FALLBACK` 设为空值可关闭备用暗号。正式配置仍由邮箱会话和数据库成员名单控制。

## 3. 发布到原 Netlify 站点

原地址为 [lmzlcy.netlify.app](https://lmzlcy.netlify.app/)。完成双人联调并取得发布授权后，在现有站点更新部署。

- **现有站点通过上传更新。** 使用真实 `.env.local` 执行 `npm run build:cloud`。到原站点的 **Deploys** 页面上传本次生成的 `dist`。代码中的 `public/_redirects` 已随云端构建复制到该目录。
- **现有站点连接 Git 构建。** 在原站点设置 Build 可见的 `VITE_SUPABASE_URL` 和 `VITE_SUPABASE_ANON_KEY`，按关联分支触发构建。根目录的 `netlify.toml` 指定 `npm run build:cloud`、Node.js 22 和发布目录 `dist`。缺少有效配置时，Netlify 构建会报错。 [Netlify Vite 构建](https://docs.netlify.com/build/frameworks/framework-setup-guides/vite/) · [Netlify 构建环境变量](https://docs.netlify.com/build/configure-builds/environment-variables/)

本机构建后也可用 `npm run preview` 查看生成的云端版。开发电脑没有配置时，`npm run dev:cloud` 和本机构建的云端预览会停在信封并提示配置。旧版离线礼物用 `npm run build`、`npm run package`，现有 GitHub Pages 工作流仍构建离线版。两种构建依次写入 `dist`，上传前使用最后一次云端构建的产物。

## 4. 两人验收

1. A、B 分别登录并打开花园。各自刷新一次，确认无需再次输入邮箱验证码。
2. 在 A 收藏测试照片，B 应看到白丝带提醒。B 打开白丝带，修改说明或日期，再移除照片。A 的照片管理与白丝带应分别更新。可在 Storage 查看照片及退役文件的清理结果。
3. A 寄一封测试信，B 点击来信提示进信箱拆阅。分别刷新，并核对双方可读到信件、署名、信封颜色及日期。
4. 从操作说明或木屋手账打开「今日待办」。A 新增，B 编辑、完成及移除，每次操作时另一侧保持打开手账观察。A、B 分别只收到对方的新增或完成提醒。
5. A 切换季节和时段，B 保持原景色。由 A 点击「共享当前景色」，B 先忽略一份，再接受另一份。用「相约烟花」和「相约流星」各发一份，两侧停在花园等候，确认接受后约五秒同时触发，并保持各自镜头。
6. 让 B 断网，A 修改内容。观察 B 的写入失败提示，恢复网络后核对最新内容和未读提醒。B 从操作说明退出并确认回到邮箱验证入口。
7. 在保存过 V1 收藏的浏览器访问同一站点地址，核对 V2 没有混入旧收藏。可在收藏面板下载旧版照片和信件备份，在惊喜面板下载旧版惊喜和档案备份。需还原旧文件时，在离线礼物版使用原来的导入功能。

当前的实测和待验证项目见 [V2.0 更新与验收记录](V2.0-RELEASE-NOTES.md)。
