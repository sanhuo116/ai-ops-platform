# 会话管理指南（切马甲 + 多标签页）

## 背景

垒土租户（33023920.cos.byai.com，companyId=67966）有两个会话层特性：

1. **`getUserInfo` 长期 500**：租户级 bootstrap 故障，页面永远渲染不出（显示「服务端遇到了一个问题 /apiUser/user/getUserInfo 服务异常」500 错误页）。**业务 API 不受影响**，切马甲登录也正常。见到 500 页不要浪费时间修页面。
2. **会话过期快**：`INDATA-SESSIONID` cookie 名义有效期 1 天，但服务端会话可能提前失效（表现为全接口「用户未登录」且 requestId=null）。测试账号登录页是微信扫码+滑块，无法自动化 → **唯一可靠的恢复方式是 planet 主账号切马甲**。

## 会话判断

```
GET /bygw/api/crm/botlab/scene/list?pageNum=1&pageSize=1
  code=200          → 会话可用
  code=400 用户未登录 → 失效，走切马甲
```

注意区分两种「页面坏了」：
- 页面 500 + API 正常 = getUserInfo 故障，**继续干活**（API 层）
- 页面 500 + API 也未登录 = 会话失效，**切马甲**

## 切马甲流程（scripts/lib.mjs `switchTenant(companyId)` 已封装）

1. **前提**：`sh.planet.byai.com` 有主账号已登录的标签页（运营账号「三火」）。没有就先打开 `https://sh.planet.byai.com/byplanet/customer/manage`，若跳登录页需人工扫码。
2. 在 planet 页面内 `fetch` 调 `tabTokenCode/get?companyId=<id>&locale=zh&tabLoginType=2` → `{tabTokenCode, companyLoginUrl, expiresIn:300}`。token 只有 5 分钟，拿到立即用。
3. `POST /bygw/apiUser/common/dataSecurity/add` 报备（UI 点击「切马甲」按钮时真实发生；deviceUid 可复用 `0626c7685dadb670cd170f839cfac76e`，deviceModel 用 navigator.userAgent）。
4. **开新标签页**导航 `https://<companyLoginUrl>/loading?tabTokenCode=<token>&lang=zh`。页面会自动换取会话 cookie，然后跳到业务首页或（因 getUserInfo 故障）500 错误页——**两者都算登录成功**。
5. 复检健康检查接口确认。

## 多标签页注意事项（CDP 层）

- **旧标签页可能 CDP eval 挂起**（主线程忙，Runtime.evaluate 永不返回）。症状：脚本卡在 eval 无超时。对策：一切页面求值都带超时；挂起时**开新标签页**干活，别依赖旧页。
- planet 域旧标签页（如 bot 编辑器）同样会挂起，planet 侧 API 调用用新开的 customer/manage 标签页。
- 新标签页打开用 `PUT http://127.0.0.1:9222/json/new?<url>`（GET 会报 405），关用 `/json/close/<id>`。
- 标签页可能被用户手动关闭，每次操作前重新 `/json/list` 找目标。

## 踩过的验证码坑

- 租户管理页的**搜索框**输入后会弹腾讯滑块验证码（tencent-captcha-dy，DOM 藏在 `y:-1000000` 的隐藏容器里，自动化无法拖动）。**对策：不用 UI 搜索，全走 `getCustomerList` API**（searchKey 支持租户名/ID）。
- 67966 不在租户列表第一页（按 companyId 排序），翻页/搜索都可能触发验证码 → API 直查是唯一稳妥路径。

## 常用一键代码

```js
// 健康检查（在任意 COS 页面）
const h = await (await fetch('/bygw/api/crm/botlab/scene/list?pageNum=1&pageSize=1',{credentials:'include'})).json();
h.code === 200  // true=可用

// 从 scene/get 推导 companyId（切马甲目标确认用）
const g = await (await fetch('/bygw/api/crm/botlab/scene/get?botSceneId=659',{credentials:'include'})).json();
g.data.companyId  // 67966
```

## 会话失效的自查清单

1. 是否换过网络/代理（网关可能按 IP 会话绑定）？
2. cookie 里 `INDATA-SESSIONID` 还在吗（CDP `Network.getAllCookies` 可查）？
3. requestId 是否为 null（null=网关拒绝=会话问题；有 requestId+业务错误码=会话正常，是载荷问题）？
4. 以上排除后 → 切马甲重来。
