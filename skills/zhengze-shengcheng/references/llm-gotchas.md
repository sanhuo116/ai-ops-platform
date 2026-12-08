# LLM 网关调用稳定性方案（byai 网关 + deepseek-v4.1-flash）

实测环境：`https://model.indata.cc/v1/chat/completions`，OpenAI 兼容。请求 `deepseek-v4.1-flash` 时网关可能映射到其他底层模型（响应 `model` 字段不同，属正常）。

凭据链：环境变量 `BYAI_API_KEY` → macOS 钥匙串 `security find-generic-password -a dsh-llm -s BYAI_API_KEY -w`。密钥不落代码、不进日志。

## 五个坑与对策

### 1. 网关 ~60s 硬超时（tengine 层）
长任务（长思考+长输出）必然 504。
- 对策：拆短调用（一次只干一件小事）；请求参数加 `chat_template_kwargs:{enable_thinking:false}`（对部分映射模型不生效，不能只靠它）；`max_tokens` 控制在网关窗口内能完成的量级。

### 2. 思考文本泄漏进 content
`enable_thinking:false` 不总生效，推理型模型会把 "We need answer in Chinese? ..." 这类思考直接写进 content。
- 对策①解析兜底：`parseJSONLoose` —— 对文本中每个 `{` 从后往前尝试平衡括号匹配，取最后一个能 `JSON.parse` 的对象（思考在前、正文在后的形态可救）。
- 对策②（更有效）：**prompt 末尾显式写「禁止任何分析、翻译或解释，不要输出思考过程，第一步就直接输出 JSON 对象」**。实测短句歧义型任务（如「我要投诉」触发长英文思考）从 100% 解析失败降到 0 失败，且响应时间减半（39s→35s，输出 7180→290 字符）。

### 3. 占位符照抄
JSON 模板示例里写 `{"regex":"完整正则"}`，模型会原样输出 `"regex":"完整正则"` 甚至 `"..."`；`response_format:json_object` 也拦不住。
- 对策①模板不放占位示例值（或放真实样例并注明「仅为格式示例，禁止照抄」）。
- 对策②（根治）：**不让 LLM 产出结构化技术产物**。LLM 只出语义内容（句子列表、词元），正则等技术产物由引擎确定性组装。占位符类输出用过滤器拒绝（`/^恰好|^泛化句\d|^核心词$/` 等）。

### 4. finish_reason=length（静默截断）
中文 15+10 条句子实际消耗 token 是英文的数倍；maxTokens 给小了 → JSON 写到一半被掐 → parse 失败，且**没有任何报错**（content 看似正常开头）。
- 排查：看响应 `finish_reason` 和 `usage.completion_tokens` 是否顶到 max_tokens。适配层应把 `finishReason` 透出。
- 对策：中文列表类任务 maxTokens ≥2400；prompt 限句长（如「每句不超过 15 个字」）。

### 5. content 全空（思考耗尽预算）
`finish=length` 且 `content=""`、`reasoning_content` 满页 —— 全部预算被思考吃光。
- 对策：maxTokens 加大留正文余量；`response_format:{type:'json_object'}` 在部分映射模型上能压思考；仍空则换温度/加禁思考指令重试；连续失败走本地兜底。

## 排查路径（拿到异常先看什么）

1. `finish_reason`：`length` → 加预算或限句长；`stop` → 内容层问题。
2. `usage.completion_tokens`：顶满 → 截断；很小 → 思考/拒绝。
3. content 开头：英文推理体 → 思考泄漏 → 上禁思考指令 + parseJSONLoose。
4. JSON 平衡性：不平衡 → 截断或思考插入 → parseJSONLoose 后扫描。
5. 连续 2 次失败 → 重试（5xx 退避 1.2s；4xx 不重试）→ 仍失败 → 本地兜底（兜底也走同一验证管线，保证产出结构一致）。

## 重试与降级策略（scripts/gen-engine.mjs 实现）

- chat 层：5xx 重试 ×2（退避 1.2s），4xx 标记 noRetry 直接抛。
- 列表层：最多 3 次尝试（第 1 次带 enable_thinking:false，后续只带 json_object），间隔 1s。
- 词元层：1 次尝试，失败本地推导（字典词扫描 + bigram 频率），不阻塞主链路。
- 生成层：全失败 → 本地兜底生成列表 + 同一搜索修复管线（来源标记 fallback，意图加「（兜底）」前缀，不假装是 LLM 产出）。
