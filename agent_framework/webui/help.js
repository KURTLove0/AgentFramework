'use strict';

// The guide is local. Only the route and visible controls inform its recommendations.
const helpTopics = [
  {id:'start', title:'快速开始', icon:'play', group:'常用', articles:[
    {title:'准备智能体', body:'打开「智能体」，点击「创建智能体」，填写名称和工作指令。初次体验可选择离线模拟，保存后再开始任务。', route:'agents', selector:'.agent-directory-head [data-action="new-agent"]', label:'创建智能体', aliases:'入门 第一次 从一个任务开始'},
    {title:'新建任务并填写目标', body:'选择执行智能体，写清要解决的问题和期望的交付物。需要依据时，可以关联知识库里的资料。', route:'new', aliases:'创建任务 交办任务'},
    {title:'查看结果与继续追问', body:'在「运行记录」中打开任务。查看回答后，可以继续提问，也可以在「本轮记录」里核对执行状态。', route:'runs', selector:'#run-search', label:'搜索运行记录'}
  ]},
  {id:'shortcuts', title:'键盘快捷键', icon:'grid'},
  {id:'workbench', group:'工作空间', articles:[
    {title:'处理待办事项', body:'在「待办事项」按类型或操作筛选。打开事项查看原因，再按页面提示授权、补充材料或核对状态。浏览器后退可回到原事项。', route:'workbench', selector:'#workbench-inbox', label:'定位待办事项', aliases:'待授权 审批 受阻'},
    {title:'查看正在进行的任务', body:'切换到「最近运行」查看近期任务。要按状态统计或查找已归档任务，展开工作台的状态明细，选择相应数量。', route:'workbench', selector:'#workbench-recent', label:'定位最近运行'},
    {title:'集中查看新回复', body:'在工作台打开「回复收件箱」，按任务名称或正文查找。点「读全文」后用左右方向键切换回复，按 Esc 返回列表。阅读不会自动标为已阅。点「已阅并继续」可确认当前回复并查看下一条。也可按页标记并撤销。升级前的回复默认已阅，切换到「全部回复」可查看。', route:'workbench', selector:'#workbench-reply-inbox', label:'定位回复收件箱', aliases:'未读 新消息 待阅 已阅 排队追问 撤销 连续阅读 看原文'},
    {title:'在收件箱标记重要回复', body:'点击列表中的书签图标或全文上方的「标记回复」，待阅状态保持不变。想找已读过的书签，可同时选「已阅」和「已标记」。点右上角「已标记回复」即可跨任务整理导出。取消标记后，可在原清单中点「找回回复」。', route:'workbench', selector:'#workbench-reply-inbox', label:'定位回复收件箱', aliases:'收藏回复 未标记 标记状态 书签 核对结果'},
    {title:'设置任务跟进提醒', body:'在「跟进提醒」里点「新建提醒」选择任务，或从对话的「更多操作」进入。按本机时间选好日期和时间，写下要跟进的事。到期数量会显示在工作台和侧栏。处理后点「标为完成」，需要时可以重新安排。提醒不会执行任务或发送系统通知。', route:'workbench', selector:'#workbench-reminders', label:'定位跟进提醒', aliases:'到期 改期 复查 备注 稍后跟进 任务提醒'},
    {title:'批量改期或完成提醒', body:'在「跟进提醒」里筛选任务，点「批量处理」，最多勾选 100 项。核对时间和备注后确认，结果页可撤销本次更改。断线后在原标签页点「核对批量结果」，核对不会重复提交。', route:'workbench', selector:'#workbench-reminders', label:'定位跟进提醒', aliases:'统一改期 批量跟进 批量完成 批量处理提醒 撤销改期'},
    {title:'将跟进提醒导出到日历', body:'打开「跟进提醒」，筛选后点「导出日历」。勾选未到期的提醒，核对预览后下载 .ics 文件。任务名和备注默认不写入。将文件导入日历后，请确认通知设置。之后的改动不会自动同步。', route:'workbench', selector:'#workbench-reminders', label:'定位跟进提醒', aliases:'日历导出 导出日历 ics iCalendar 到点提醒 日程'},
    {title:'找回未发送的消息草稿', body:'在工作台打开「消息草稿」，搜索本机保存的追问或任务名称。可复制原文、回到输入框继续编辑，或定位待核对的发送记录和排队修改。其他标签页中的未保存输入只能回到原标签页查看。', route:'workbench', selector:'#workbench-drafts', label:'定位消息草稿', aliases:'草稿箱 继续输入 查找未发送消息 多个页面'},
    {title:'备份和恢复未发送的追问', body:'清理浏览器数据前，请在「消息草稿」中点「备份草稿」，勾选并下载。文件含明文和账号标识，请妥善保管。回到原账号和工作空间，点「恢复草稿」选文件、核对原文，再点「恢复所选」。只写入原任务的空白草稿，已有输入会保留，不会发送消息。', route:'workbench', selector:'#workbench-drafts', label:'定位消息草稿', aliases:'导出 导入 草稿箱 迁移 更换浏览器 本机备份 JSON'},
    {title:'暂存多份任务设置', body:'填写目标后点「暂存并关闭」。在工作台的「任务暂存箱」中搜索目标或智能体，点「取回编辑」。已有自动草稿时，核对两份目标并确认交换。每个工作空间可暂存 60 份。取回不会自动启动任务。智能体版本变化或旧草稿未记录版本时，请核对配置并重新选择。断线后可点「核对结果」。', route:'workbench', selector:'#workbench-task-shelf', label:'定位任务暂存箱', aliases:'取回 编辑 自动草稿 暂存并关闭 交换草稿'},
    {title:'找回未保存的任务设置', body:'刷新后在原标签页的工作台点「恢复本页设置」。已有自动草稿时可分别核对两份目标。多份副本可展开「其他本页副本」查看。要关闭标签页，请先用「暂存并关闭」。如果上次提交结果未确认，请先核对原任务。', route:'workbench', selector:'#workbench-restore-task-local', label:'定位本页副本', aliases:'本页副本 刷新丢失 恢复任务设置 继续设置'},
    {title:'开始另一项任务', body:'点击「新建任务」选择智能体。已有未完成的草稿时，先核对目标和执行配置，再决定是否沿用。', route:'new'}
  ]},
  {id:'conversation', title:'任务对话', icon:'list', articles:[
    {title:'合并两个页面的消息草稿', body:'同一任务的两个页面输入不同时，在输入区点「核对草稿」→「合并编辑」。从本页或共享草稿选取文字，插入右侧合并稿，也可以换行追加全文。另一页有新改动时，点「重新核对草稿」查看新版，合并稿会保留。点「保存合并稿」只更新本页和浏览器中的共享草稿，发送前仍可修改。', route:'runs', selector:'#task-chat-input', label:'回到输入框', aliases:'多页冲突 标签页 追问 共享草稿 合并稿 重新核对'},
    {title:'从本地文本文件选取材料', body:'在任务目标、追问、排队消息编辑或知识正文中点击「导入文本」，也可拖入一个文件。查找关键词，或输入 2-5 选取第 2 到第 5 行。点击「查看前后文」核对插入位置。预览在浏览器内完成，确认插入后才按原规则保存草稿。', route:'runs', selector:'#task-chat-import', label:'定位导入文本', aliases:'导入文本 文件 摘录 选择行 拖放 日志 Markdown CSV UTF-8'},
    {title:'保存和插入常用指令', body:'在任务目标或追问旁点「常用指令」。点「新建」可带入选中文字或整段输入。用 {{项目}} 标出每次要填的内容。选择已保存的指令，填好变量并核对预览，再插入光标处或替换选中文字。', route:'runs', selector:'#task-chat-prompts', label:'定位常用指令', aliases:'常用语 提示词模板 复用要求 变量'},
    {title:'定位提问和回复', body:'在「目录」按轮次跳转，或用「查找对话」搜索正文。可选「我的要求」或「智能体回复」。按 Enter 查下一处，Shift + Enter 查上一处。输入匹配序号后点「跳转」。点「返回输入区」继续追问。', route:'runs', selector:'#task-search-toggle', label:'定位查找对话', aliases:'搜索聊天 消息 匹配序号'},
    {title:'核对发送结果', body:'发送后没收到回执，点「核对发送结果」。若已收到，点「返回对话」。若暂未查到，可查看原文后重试，或选「放弃本次发送」并确认。放弃会保留输入框里的文字，已经收到的消息仍可在对话里查看。', route:'runs', selector:'#task-chat-input', label:'回到输入框', aliases:'未送达 发送失败 重试原消息 放弃发送 草稿'},
    {title:'暂停和恢复后续消息', body:'打开「消息队列」，可先点「暂停后续消息」，再逐条加入追问。已开始的轮次会继续。点「队列已暂停」核对顺序和全文。选中队首点「仅处理下一条」，完成后队列仍暂停。想让剩余追问依次执行，点「恢复并处理」。', route:'runs', selector:'#task-queue-open', label:'定位消息队列', aliases:'暂停排队 自动处理 恢复队列 暂停后续消息 逐条处理 回到队首 仅处理下一条'},
    {title:'修改排队消息', body:'在排队消息下点「修改消息」，保存后仍在原队列位置。关闭后可在同一标签页继续修改。遇到冲突时，先核对当前消息再决定保留哪一版。', route:'runs', selector:'#task-message-list', label:'回到消息列表', aliases:'队列 编辑 修改记录'},
    {title:'取消排队', body:'在排队消息下点「取消排队」。没有收到回执时，点「核对排队状态」。消息仍在排队时，核对内容后可以再次取消。已经开始处理的消息可在任务顶部停止本轮。', route:'runs', selector:'#task-message-list', label:'回到消息列表', aliases:'队列 取消发送 重试取消'},
    {title:'导出任务与对话', body:'在任务右上角打开「更多操作」，选择「导出任务」。用 Markdown 阅读，用 JSON 处理数据。需要修改历史和执行记录时，选择 ZIP。', route:'runs', selector:'#task-actions-toggle', label:'定位更多操作', aliases:'导出对话 下载 聊天记录'},
    {title:'核对回复里的引用原文', body:'展开回复中的「来源引用」，点「核对原文」。窗口会打开回复引用的资料版本。原文中有多处相同文字时，用箭头逐处核对前后文。切到「资料信息」查看来源、有效期和使用限制。撤回或过期的资料仅供历史核对。', route:'runs',selector:'#task-message-list',label:'定位任务对话',aliases:'核对原文 引文 资料来源 定位引文 撤回 版本 引用原文'},
    {title:'引用回复继续追问或新建任务', body:'在已完成的回复下点击「引用回复」，选中文字或按 Enter 查找，再选择「带入追问」或「带入新任务」。核对内容后自行发送或开始任务。使用过知识资料的回复会带入一行引用位置，请保留完整的一行。发送后可点击「查看引用」。', route:'runs', selector:'#task-message-list', label:'回到消息列表', aliases:'选段 原文 引文 摘录 引用全文 查看引用'},
    {title:'标记和查找关键回复', body:'点击已完成回复下方的「标记回复」。在「目录」打开「只看已标记回复」，按内容或轮次查找。点结果可跳转到正文，点「已标记」可取消标记。', route:'runs', selector:'#task-message-list', label:'回到消息列表', aliases:'收藏回复 书签 重要结论'},
    {title:'挑选回复导出', body:'在「导出任务」中点「挑选回复导出」，或从目录导出匹配的已标记回复。勾选轮次后可预览 Markdown 并复制或下载，也可以点「预览阅读版」，核对标题和正文后下载 HTML。打开文件可离线阅读、打印或另存为 PDF。回复可能复述提问，分享前请核对敏感信息。', route:'runs', selector:'#task-actions-toggle', label:'定位更多操作', aliases:'只导出回复 精选回复 复制全文 阅读版 HTML 打印 PDF'},
    {title:'修改任务名称、收藏或归档', body:'在「更多操作」中选择相应操作。归档后可以在运行记录的「已归档」范围中找回。', route:'runs', selector:'#task-actions-toggle', label:'定位更多操作', aliases:'重命名 改名 收藏任务 归档任务'},
    {title:'查找关联任务', body:'在「更多操作」中打开「关联任务」，查看来源和基于本任务新建的任务。继续追问的内容仍在原对话。', route:'runs', selector:'#task-actions-toggle', label:'定位更多操作', aliases:'任务关系 来源任务'},
    {title:'核对执行配置', body:'在「任务信息」核对首轮配置，或从某轮回复的「完整记录」打开「核对执行配置」。可逐处对比当时和现在的工作指令。「用指令新建智能体」会打开独立草稿，默认模拟运行。原智能体的技能、工具和领域不会带入。', route:'runs', selector:'#task-properties-toggle', label:'定位任务信息', aliases:'旧版指令 归档智能体 运行配置 新建智能体'},
    {title:'对比来源配置', body:'基于已有任务或一条回复新建时，在执行智能体下方点「对比来源配置」。两栏分别显示来源运行和表单里选中的配置。尚未选择智能体时，可先点「查看来源配置」。核对不会修改任务或恢复许可。', route:'runs', selector:'#task-actions-toggle', label:'定位更多操作', aliases:'基于此任务新建 原任务版本 对比原指令'}
  ]},
  {id:'run', title:'任务运行详情', icon:'clock', articles:[
    {title:'核对等待授权的操作', body:'在「工具操作」查看提案，点击「确认具体操作」核对项目、环境和报告。展开「审查工具参数」可查找字段。确定执行时再点击「授权并继续」。如未收到回执，先点「核对当前状态」，核对不会再次提交。', route:'runs', selector:'#tab-actions', label:'定位工具操作', aliases:'授权确认 写入草稿 待授权 审查 回执'},
    {title:'核对执行进度和结果', body:'在「运行过程」查看执行进度和中断原因。切换到「结果」查看交付内容。任务仍在执行时，结果可能还未生成。', route:'runs', selector:'#tab-trace', label:'定位运行过程', aliases:'为什么没有结果 执行失败'},
    {title:'查看来源与检查记录', body:'选择「来源与检查」核对验收依据，在「工具操作」查看执行参数。点击「完整记录」可按事件、序号或内容搜索。', route:'runs', selector:'#tab-evidence', label:'定位来源与检查', aliases:'工具调用 证据 更多运行记录'},
    {title:'查找运行 ID', body:'展开「配置与运行标识」查看运行 ID、项目与执行身份。回到运行记录后，可用运行 ID 搜索同一任务。', route:'runs', selector:'#run-configuration-summary', label:'定位配置与运行标识', aliases:'运行编号 任务编号'}
  ]},
  {id:'runs', articles:[
    {title:'跨任务查找已标记回复', body:'在「运行记录」点击「已标记回复」，可按回复正文、任务名称和归档范围搜索。点结果回到原文，浏览器后退可返回刚才的列表。误点「取消标记」后，可在窗口内点「重新标记」。原清单若仍显示不可用，可点「找回回复」。', route:'runs', selector:'#run-reply-library', label:'定位已标记回复', aliases:'回复书签 找回结论 收藏回复'},
    {title:'合并导出多项任务的回复', body:'打开「已标记回复」，点「整理导出」。可跨页勾选 50 条，点「查看已选」调整顺序，再预览、复制或下载 Markdown。点「预览阅读版」可编辑文档标题，下载 HTML 后用浏览器打印或另存为 PDF。来源原文需单独勾选。移出清单会保留原标记。', route:'runs', selector:'#run-reply-library', label:'定位已标记回复', aliases:'跨任务导出 整理回复 合并回复 批量导出 书签'},
    {title:'保存和使用回复清单', body:'在「查看已选」里点「保存清单」。下次从「已标记回复」或全局搜索打开「回复清单」，按名称查找。点「使用清单」继续整理和导出。修改后可更新清单或换名另存副本。有不可用的条目时，可点「找回回复」，核对摘要后勾选，按原顺序恢复。删除清单会保留原标记。', route:'runs', selector:'#run-reply-library', label:'定位已标记回复', aliases:'保存清单 更新清单 副本 回复顺序 恢复清单 找回回复 重新标记 不可用'},
    {title:'还原清单的历史版本', body:'在「回复清单」中打开一份清单，点击「历史版本」，选择之前的名称和顺序。核对移位和失效条目，需要时改名，再点「还原为新版本」。原标记保持不变。每份清单保留最近 10 个旧版本，删除清单时一并清除。', route:'runs', selector:'#run-reply-library', label:'定位已标记回复', aliases:'还原清单 误删条目 撤销更新 顺序恢复 历史版本'},
    {title:'找回已归档任务', body:'在运行记录中打开筛选，切换归档范围到「已归档」或「全部」，再按名称或目标搜索。还看不到时，检查状态、收藏和日期条件。', route:'runs', selector:'#run-filters-toggle', label:'定位筛选', aliases:'找不到任务 恢复任务 历史任务'},
    {title:'批量收藏和归档', body:'点击「批量整理」，跨页勾选最多 100 项。更改筛选或排序会清空选择。选择操作后先核对可处理的任务及跳过原因。提交后，可在结果窗口中撤销本次更改。', route:'runs', selector:'#run-batch-toggle', label:'定位批量整理', aliases:'多选 本页全选 取消收藏 移回列表 批量操作'},
    {title:'核对批量整理结果', body:'如果提交后连接中断，回到原标签页，点击「核对批量整理」。只有服务确认暂时查不到记录时，才能用原编号重试。放弃核对只会移除本页记录，已经发出的操作仍可能生效。', route:'runs', selector:'#run-batch-recover', label:'定位核对入口', aliases:'批量重试 批量恢复'},
    {title:'保存常用筛选', body:'选好关键词、状态和日期后点击「保存筛选」。日期默认固定。使用「近 7 天」等范围时，可选择每次使用时重新计算。', route:'runs', selector:'#run-presets', label:'定位常用筛选', aliases:'日期范围 近7天'},
    {title:'备份和恢复常用筛选', body:'在「运行记录」里打开「常用筛选」，点「备份筛选」勾选要下载的项目。文件包含搜索词和账号标识，请妥善保管。换浏览器后，在原账号和工作空间点「恢复筛选」选文件。同名筛选可保留本机、另存副本或替换。结果页可撤销本次恢复。', route:'runs', selector:'#run-presets', label:'定位常用筛选', aliases:'导出筛选 导入筛选 更换浏览器 恢复条件'},
    {title:'搜索对话内容', body:'打开搜索与命令，输入提问或回复里的词。选择带有匹配内容的任务结果，可跳到对应轮次。', route:'command', aliases:'全局搜索 查找回复'}
  ]},
  {id:'daily', articles:[
    {title:'找回没保存的计划', body:'编辑计划设置或调整日期时，底栏显示「已存本页」即可暂存并关闭。刷新后回到原标签页和工作空间，从「本页草稿」继续编辑。看到「保存结果待核对」时先核对结果。请重新确认未保存的授权和自动启动设置。关闭标签页或清理浏览器数据可能丢失草稿。', route:'daily', selector:'#daily-heading', label:'定位每日任务', aliases:'每日计划草稿 恢复 刷新 意外关闭 暂存并关闭 继续编辑 保存结果待核对'},
    {title:'备份和恢复计划草稿', body:'在「每日任务」点「草稿备份与恢复」，勾选后下载。文件含明文目标和原计划，请妥善保管。存储空间不足时可在编辑器点「备份当前输入」。换浏览器后，在原账号和工作空间点「从文件恢复」，核对后点「恢复所选」。已有副本会保留，恢复到本页后仍须手动保存计划。', route:'daily', selector:'#daily-draft-transfer', label:'定位草稿备份与恢复', aliases:'每日任务 计划草稿 JSON 文件 导入 导出 换机 迁移 备份当前输入 存储空间不足 撤销恢复'},
    {title:'两个窗口都改了计划怎么办', body:'保存冲突后点「核对当前设置」。修改不同模板时可以一起保留。同一模板发生冲突时，逐项选择保留本页草稿或已保存版本，目标、智能体和授权一起保留。若双方只调整了日期，可以点「对照并合并日期」逐日选择。合并后仍可编辑，点保存才会写入。', route:'daily', selector:'#daily-settings', label:'定位计划设置', aliases:'跨窗口 另一窗口 合并 版本冲突 日期冲突 计划设置'},
    {title:'生成每日计划', body:'进入「计划设置」，为每项模板选择智能体并填写目标。手动执行时，保存设置并生成今日计划，核对目标和固定版本后再派发。', route:'daily', selector:'#daily-settings', label:'定位计划设置', aliases:'每日任务模板'},
    {title:'为什么两个模板只派发了一次', body:'同一智能体在同一天安排了相同的对话目标时，派发会复用同一任务。在「计划设置」查看「同日同目标」下的首次重合日期，点击任务编号可跳到另一项。想分开执行时，可修改目标、错开重复日期，或在「未来 7 天」按日期调整。已派发的任务保留原记录。', route:'daily', selector:'#daily-settings', label:'定位计划设置', aliases:'重复任务 定时派发 复用 目标重合 同日同目标'},
    {title:'只在指定星期安排任务', body:'在「计划设置」里为每项模板勾选重复日期。例如，周一准备例会，周五整理周报。保存后打开「未来 7 天」，选择日期查看对应模板，点「编辑」可直接修改目标和日期。预览按计划时区和当前设置计算。已派发的任务保留原设置。', route:'daily', selector:'#daily-settings', label:'定位计划设置', aliases:'每周重复 星期 工作日 周末 排期 七天安排'},
    {title:'定时派发和自动启动有什么区别', body:'展开「执行时间与启动设置」。定时开启后，服务会按所选时区汇总并派发任务。只有勾选「派发后自动启动任务」才会自动执行。定时运行需要本地服务保持开启。', route:'daily', selector:'#daily-settings', label:'定位计划设置', aliases:'定时任务 自动执行 设置定时 定时生成 每天自动'},
    {title:'临时跳过或补排任务', body:'打开「未来 7 天」，选择日期后点击「按日期调整」。勾选当天要执行的任务，或连续跳过一段日期。可切换到更远的日期修改，核对清单后一次保存。指定日期优先于每周安排，点击「恢复常规」即可取消。若已到定时派发时间，保存后可能立即派发。', route:'daily', selector:'#daily-week-toggle', label:'定位未来 7 天', aliases:'节假日 放假 休息日 调休 补班 撤销 上次调整 临时排期'},
    {title:'查找历史计划', body:'打开「计划历史」，输入日期、目标、智能体或受阻原因。「近期计划」含最近 60 份及更早仍在处理或派发中断的计划。切到「全部历史」可保留条件，指定起止日期，按状态筛选。按 ↓ 进入结果，按 Page Up 或 Page Down 翻页，按 Enter 打开。再次打开历史可继续查找。', route:'daily', selector:'#daily-history', label:'定位计划历史', aliases:'查询每日计划 全部历史 日期范围 翻页'},
    {title:'查看计划里的任务进展', body:'当计划有关联任务时，点「查看任务进展」。派发、复用和生成时待办中的同一任务只计一次。选择「待处理」找出需要操作的任务，或选择「待办状态已变化」核对生成后的变化。点击任务名称进入工作台，返回后自动重读。其他窗口处理了任务时，点「刷新进展」。', route:'daily', selector:'#daily-progress-open', label:'定位任务进展', aliases:'当前状态 首轮 后续执行 排队 改名 已归档 复用待办'},
    {title:'整理进展报告', body:'在每日任务点「进展报告」，选单日、近 7 天、近 30 天，或修改起止日期后点「生成报告」。可选最多 31 天。同一任务跨日只计一次，按读取时的状态统计。默认只列数量。勾选「附任务内容」前请确认分享范围，再预览、复制或下载文本和 CSV。', route:'daily', selector:'#daily-report-open', label:'定位进展报告', aliases:'日报 周报 月报 工作交接 进度汇报 导出表格 下载CSV'},
    {title:'定位计划原文', body:'在计划内输入目标、智能体或受阻原因，按 Enter 查看第一处，按 Shift + Enter 从最后一处开始。「在计划中查看」会回到对应任务并选中原文。查找范围跟随当前筛选，派发范围不变。', route:'daily', selector:'[data-daily-search]', label:'定位计划内查找', aliases:'查找关键词 定位原文 受阻原因'},
    {title:'处理派发中断与受阻任务', body:'点击受阻项的「修正任务模板」，重新选择智能体版本并核对授权。保存后按提示重新生成今日计划。已经派发的任务保留原目标和版本，点「编辑后续模板」只修改后续安排。派发中断时，核对原因后可选择「重试原计划」，已创建的任务会复用。', route:'daily', selector:'#daily-history-failed', label:'定位派发中断', aliases:'派发失败 任务受阻'},
    {title:'核对派发范围', body:'点「核对派发范围」查看整份计划，逐项核对预计新建、复用和受阻的任务。若筛选隐藏了待派发任务，或计划会自动启动，点派发后会先打开清单。确认时如有变化，请查看更新后的结果再决定。点「核对已派发任务」只查看状态。', route:'daily', selector:'[data-daily-preview]', label:'定位核对入口', aliases:'隐藏任务 重复待办 派发前确认'}
  ]},
  {id:'evaluations', articles:[
    {title:'处理基础标准提醒', body:'展开提醒查看原因和执行记录，核对后再确认已阅。已确认的提醒仍可查阅，确认不会改变评测结果。', route:'evaluations', selector:'#evaluation-alert-title', label:'定位基础标准提醒', aliases:'评分 低分 确认提醒'},
    {title:'查看历史评测', body:'按目标或智能体搜索，打开评测明细查看当时使用的标准、扣分原因和验收记录。历史补评按配置的时间范围执行，列表筛选不会缩小补评范围。', route:'evaluations', selector:'#evaluation-history-search', label:'定位历史搜索', aliases:'评测历史 历史补评'}
  ]},
  {id:'workspaces', articles:[
    {title:'切换工作空间', body:'点击顶部当前空间名称，按名称或所属业务搜索。进入后先核对顶部名称，再查看该空间的任务与智能体。', route:'current', selector:'#workspace-picker-picker', label:'定位空间切换', aliases:'切换空间 工作区'},
    {title:'创建或恢复工作空间', body:'在工作空间管理中创建空间并填写业务和场景。要找回误删的空间，切换到已删除列表，核对名称后再恢复。', route:'workspaces', selector:'#workspace-directory-search', label:'定位空间搜索', aliases:'恢复空间 删除空间'}
  ]},
  {id:'agents', group:'构建与编排', articles:[
    {title:'创建执行智能体', body:'填写名称和工作指令，选择运行时与模型，再检查技能和处理领域。保存后可从目录点击「开始任务」。', route:'agents', selector:'.agent-directory-head [data-action="new-agent"]', label:'定位创建智能体', aliases:'新建智能体 agent'},
    {title:'核对版本与工作指令', body:'在智能体目录点「查看详情」→「工作指令」→「指令历史」，选中旧版，逐处对比。点「带入编辑器」只替换工作指令，保留当前模型和技能。检查并保存后生成新版本，历史任务仍使用执行时的配置。', route:'agents', selector:'#agent-search', label:'定位智能体搜索', aliases:'配置版本 历史记录 找回旧指令 对比工作指令'},
    {title:'智能体在选择列表里消失了', body:'检查顶部工作空间名称，再到智能体目录查看「已归档」。确认是需要的智能体后恢复使用。', route:'agents', selector:'#agent-search', label:'定位智能体搜索', aliases:'找不到智能体 无可用智能体'}
  ]},
  {id:'workflows', articles:[
    {title:'从实际输出生成断言', body:'在节点调试的「输出」、批量对比的当前组或执行历史回放中点击「设为预期输出」。选择已有测试组或新建一组，勾选要核对的字段。ID、UUID 和时间戳默认不选，可手动选回。点「忽略动态字段」只会取消这些字段。每个选中字段生成一条「等于」断言，替换该组同一节点的原有等值断言，保留其他规则。新组使用当前画布的固定值，没有固定值时运行完整工作流。若要验证节点重新执行的结果，请让该节点保持未固定。', route:'workflows', selector:'#flow-section-definitions', label:'定位工作流目录', aliases:'工作流 断言规则 生成 自动 预期输出 动态字段 忽略 时间戳 ID 测试组 勾选'},
    {title:'为每组测试数据配置预期输出', body:'在「调试 → 批量测试」中点击组名旁的「配置断言」。选择输出节点、字段和判断方式，例如用 matched 等于 true 检查条件分支，用 content 包含「已批准」检查智能体输出。字段留空并选择「等于」可校验完整 JSON。保存后批量运行，执行成功且所有规则满足才算通过。未配置断言的组可照常对比。点击「定位未通过的断言」，选择标红节点核对预期值、实际值和具体字段。「回放本组」会保留当时的判定。点击断言数量可修改规则，删除全部规则并保存即可清空。', route:'workflows', selector:'#flow-section-definitions', label:'定位工作流目录', aliases:'工作流 批量测试 数据组 自动判定 断言失败 输出字段 预期值 通过 高亮 规则'},
    {title:'批量测试与定位异常节点', body:'先固定节点输出并保存几组测试数据。在编辑器的「调试」面板或「画布工具」中点击「批量测试」，勾选数据组并运行。各组依次使用自己的固定值，某组失败后其余组继续运行。选择基准组，再点击其他组，查看各节点的输入路径、分支、输出差异和耗时。勾选「仅看差异和异常」缩小范围，点击「定位失败组」查看错误，点击「定位到画布」修改对应节点。可以在「执行历史」中打开批量测试记录，选择「对比本批」。', route:'workflows', selector:'#flow-section-definitions', label:'定位工作流目录', aliases:'工作流 批量运行 测试数据组 基准组 路径变化 执行失败 变慢 帮助'},
    {title:'编排工作流节点', body:'选择「可视化创建」，从左侧节点库拖入节点。知识检索、条件分支和分支汇合都可独立运行。把条件分支拖到上游节点，分别从 True 和 False 端口连到下游。汇合互斥路径时选择「任一上游成功」。在节点目标、检索词或文本比较值下展开「引用上游变量」，选择上游，点击字段插入光标处，或拖入输入框。上游节点改名后引用依然有效。点击卡片上的运行按钮可单独调试，按需补跑上游。左侧「调试」面板可切换节点和输入、输出，查看实际字段或 JSON。把字段名拖到下游卡片或文本框即可插入变量。运行成功后可在「输出」中点击「固定输出」，选择「编辑」修改 JSON 并保存。画布调试会直接使用固定值，跳过不再需要的上游。清空调试数据仍会保留固定值。点击卡片上的「已固定」可取消固定。正式运行和从历史快照重新执行不使用当前固定值。点击「运行工作流」从头运行当前画布。查看节点状态、耗时和实际经过的高亮连线。点击「定位失败节点」查看错误，修正后选择「从失败节点重试」，复用仍有效的上游结果。打开「执行历史」选择画布运行或正式运行。点击「播放」或拖动进度条回放路径，选中节点查看输入输出。在「输出」下选择「固定到当前画布」，可直接复用历史节点的成功结果。左侧「调试」面板中点击「保存为组」保存当前全部固定输出。在「测试数据」中切换整组，再运行下游节点。点击「管理」可覆盖或删除组。点击「从此节点重新执行」生成一条新的画布记录。编辑器也可按当前草稿从任意节点开始。画布运行在本机保留最近 100 次快照和节点数据，不创建正式任务或授予业务写入权限。', route:'workflows', selector:'#flow-section-definitions', label:'定位工作流目录', aliases:'流程图 创建工作流 拖拽 连线 画布 节点库 条件分支 分支汇合 IF True False 端口 知识检索 RAG 上游输出 引用变量 单节点运行 调试 输入输出 JSON 字段映射 运行工作流 执行路径 耗时 失败重试 执行历史 回放 重新执行 固定输出 编辑固定数据 取消固定 历史输出 固定到当前画布 测试数据组 保存为组 切换测试数据'},
    {title:'处理节点版本过期', body:'展开流程的说明与节点，检查智能体是否已归档或有新版本。确认要使用新版时，选择「更新执行配置」并核对变更。', route:'workflows', selector:'#flow-directory-search', label:'定位工作流搜索', aliases:'绑定版本'},
    {title:'跟进流程运行', body:'查看运行记录，按状态或关键词查找流程。进入详情后先处理待授权或异常节点，再打开节点任务查看证据。', route:'workflows', selector:'#flow-section-runs', label:'定位流程运行', aliases:'工作流运行失败'}
  ]},
  {id:'skills', articles:[
    {title:'导入和编辑技能包', body:'在技能目录选择「导入 ZIP」。在编辑器核对包内文件和正文，保存草稿后按需要发布。', route:'skills', selector:'#skill-search', label:'定位技能搜索', aliases:'skill 技能导入'},
    {title:'选择技能版本', body:'查看版本状态和内容。选用已发布的版本后，在智能体配置中核对技能绑定并保存。', route:'skills', selector:'#skill-search', label:'定位技能搜索', aliases:'技能绑定'}
  ]},
  {id:'domains', group:'资源与设置', articles:[
    {title:'定义处理领域', body:'点击「新建领域」，填写业务范围和工作方式。保存后，在智能体配置中选择适合的领域。', route:'domains', selector:'#domain-create', label:'定位新建领域', aliases:'业务领域'},
    {title:'查找已归档领域', body:'在目录中切换到已归档范围，按名称搜索。核对用途和工作方式，再决定是否恢复。', route:'domains', selector:'#domain-search', label:'定位领域搜索', aliases:'恢复领域'}
  ]},
  {id:'library', articles:[
    {title:'新增知识资料', body:'切换到「知识」，点击「新增知识」，填写标题、正文与来源。保存草稿后检查有效期，再提交审核。发布前核对版本和内容。', route:'library', selector:'#hub-tab-knowledge', label:'定位知识页签', aliases:'添加知识与资料 上传资料 添加资料'},
    {title:'查找用过这版资料的任务', body:'在已发布或已撤回的资料上点「更多操作」，选择「查看使用位置」。只显示当前工作空间中本人的任务。选「明确引用」核对交付结果中的引用。其他分类说明资料怎样进入任务，每次运行可以符合多项。展开「使用依据」查看详情，点任务名打开对应轮次。', route:'library',selector:'#hub-tab-knowledge',label:'定位知识页签',aliases:'查看使用位置 任务上下文 工具返回 历史带入 明确引用 使用依据 归档 追问'},
    {title:'核对资料版本和本页改动', body:'编辑已有资料时，点「核对改动」检查保存前的修改。目录中的「版本对比」可对照两个已保存版本。左边是基准，右边是目标。用箭头定位正文改动，切到「资料信息」检查来源、可见范围和有效期。关闭对比后再决定是否保存或发布。', route:'library',selector:'#hub-tab-knowledge',label:'定位知识页签',aliases:'版本对比 比较 差异 修改内容 基准版本 核对改动'},
    {title:'查找知识库资料', body:'在知识库输入标题或正文关键词，核对资料的状态、版本和有效期。查看原文后，再决定是否将其用于任务。', route:'library', selector:'#hub-query', label:'定位资料搜索', aliases:'文档'},
    {title:'核对业务对象的依据', body:'切换到「业务本体」，展开对象属性与关系，查看来源和断言证据，核对实际依据。', route:'library', selector:'#hub-tab-ontology', label:'定位业务本体', aliases:'证据来源 本体目录'},
    {title:'恢复断言证据草稿', body:'在原标签页刷新后，打开同一版本的「断言证据」。来源仍可用时可继续编辑引文。点击底栏的「待处理」切换草稿。未提交的人工核对需要重新勾选，关闭标签页前请保存。',route:'library',selector:'#hub-tab-ontology',label:'定位业务本体',aliases:'证据恢复 引文 核对片段'}
  ]},
  {id:'registry', articles:[
    {title:'查阅能力约定', body:'搜索能力名称或标识，区分读取与写入能力。展开约定可查看参数要求和调用范围。', route:'registry', selector:'#registry-search', label:'定位能力搜索', aliases:'权限 工具'},
    {title:'查找验收标准', body:'按标准名称或检查项搜索，打开完整约定核对验收依据。具体任务的验收结果可在本轮记录中查看。', route:'registry', selector:'#registry-search', label:'定位标准搜索', aliases:'执行标准 质量检查'}
  ]},
  {id:'runtimes', articles:[
    {title:'更改默认运行时', body:'此设备所有工作空间共用运行时设置。默认值用于新建智能体。要修改已有智能体的模型，请在该智能体的配置中选择并保存。', route:'runtimes', selector:'#default-runtime-picker', label:'定位默认运行时', aliases:'模型设置 默认模型 设置模型 更换模型'},
    {title:'核对模型登录状态', body:'选择要配置的运行时，展开「CLI 登录说明」，在终端按提示登录。离线模拟无需模型账号，真实执行会使用本机相应的登录态。', route:'runtimes', selector:'.runtime-login summary', label:'定位登录说明', aliases:'codex cursor qoder 模型登录 连接失败'}
  ]},
  {id:'local', title:'本地运行', icon:'monitor', articles:[
    {title:'重新启动本地服务', body:'默认启动脚本只监听本机。在项目目录中运行下面的命令。重新启动时，请使用原来的数据目录、租户和用户。', aliases:'服务离线 断开连接 启动命令 localhost', code:'sh scripts/start.sh'},
    {title:'选择模拟或真实执行', body:'离线模拟适合检查授权和验收流程。真实模型会使用所选服务和本机登录态。执行到需要确认的操作时，请核对内容和范围后再授权。', route:'runtimes', aliases:'mock 登录'}
  ]}
];

const helpDialog = document.getElementById('help-dialog');
const helpSearch = document.getElementById('help-search');
const helpReading = document.getElementById('help-reading');
let helpSession = null;
function helpFocusTarget(candidate) {
  const usable = el => el?.isConnected && !el.disabled && (el.tabIndex >= 0 || el.hasAttribute('tabindex') || el.isContentEditable) &&
    !el.closest('[inert],dialog:not([open])') && el.getClientRects().length;
  const target = candidate?.isConnected ? candidate : document.getElementById(candidate?.id);
  return [target,document.querySelector('[data-action="help"]'),document.getElementById('sidebar-toggle')].find(usable);
}
function helpContext() {
  if ((state.view === 'workbench' || state.view === 'runs') && state.selected) {
    return $('#task-message-list') ? 'conversation' : 'run';
  }
  if (state.view === 'workbench' && !state.counts?.total) return 'start';
  return helpTopics.some(topic=>topic.id===state.view) ? state.view : 'start';
}
function helpTitle(topic) { return topic.title || pageNames[topic.id]; }
function helpIcon(topic) {
  return topic.icon ? icon(topic.icon) : $(`[data-nav="${topic.id}"] svg`)?.outerHTML || icon('book');
}
function helpArticles(topic) {
  if (topic.articles) return topic.articles;
  return $$('.help-shortcuts>div',helpDialog).map(row=>{
    const keys = $$('kbd',row).map(k=>k.textContent).join(' + ');
    const aliases = keys.replaceAll(' + ','').replace('⌘','cmd').replace('↑↓','方向键');
    return {title:$('dt',row).firstChild.textContent,body:keys,aliases:($('small',row)?.textContent || '')+' '+aliases};
  });
}
function helpSearchWords(query) {
  const text=query.normalize('NFKC').trim().toLocaleLowerCase()
    .replace(/^(?:请问[,， ]*)?(?:我想知道|我想|我要|我该)?(?:怎么样|怎么|如何|在哪儿|在哪里|在哪|怎样)/u,'')
    .replace(/(?:怎么办|在哪里|在哪儿|在哪|怎么用|怎么做|怎么找|怎么操作)(?:呢|啊)?[?。!]*$/u,'')
    .replace(/(.+?)(?:呢|啊)?[?。!]+$/u,'$1')
    .replace(/(?:command|cmd|meta|⌘|ctrl|control)\s*\+?\s*(?=k\b|enter\b)/gu,helpMacPlatform?'⌘ ':'ctrl ')
    .replace(/shift\s*\+\s*(?=enter\b)/gu,'shift ');
  return text.split(/\s+/).filter(Boolean);
}
function helpMarkedText(text,words,excerpt=false) {
  const word = words.find(w=>text.toLocaleLowerCase().includes(w));
  if (!word) return esc(text);
  if (excerpt) return commandMatch(text,word)?.html || esc(text);
  const hit = taskSearchOffsets(text,word,1).hits[0];
  return hit ? esc(text.slice(0,hit.start))+'<mark>'+esc(text.slice(hit.start,hit.end))+'</mark>'+esc(text.slice(hit.end)) : esc(text);
}
function helpMatches(query) {
  const words = helpSearchWords(query);
  if (!words.length) return [];
  const hits = [];
  for (const topic of helpTopics) {
    helpArticles(topic).forEach(({title,body,label,aliases,code},index)=>{
      const fields = [title,helpTitle(topic),body,label,aliases,code].filter(Boolean).map(text=>text.normalize('NFKC').toLocaleLowerCase());
      const weights = words.map(word=>fields.findIndex(text=>text.includes(word)));
      if (weights.includes(-1)) return;
      const score = weights.reduce((a,b)=>a+b,0);
      hits.push({topic,index,title,body,score,words});
    });
  }
  return hits.sort((a,b)=>a.score-b.score);
}
function helpDestination({route,selector,label},topic) {
  if (!route) return '';
  const action = (attrs,text)=>`<button type="button" class="text-button" ${attrs}>${esc(text)}${icon('arrow')}</button>`;
  if (route==='new') return action('data-action="help-new-task"','新建任务');
  if (route==='command') return action('data-help-command','搜索与命令');
  // Never run the indicated operation. Move focus so the user can review the form first.
  const detail = topic==='conversation' || topic==='run';
  if (selector && (state.view===route || route==='current' || detail) && helpFocusTargetIsVisible($(selector))) {
    return action(`data-help-focus="${esc(selector)}"`,label);
  }
  if (route==='current' || (state.view===route && !state.selected)) return '';
  const destination = selector && !detail ? `data-help-destination="${esc(selector)}"` : '';
  return `<a class="text-button" href="#/${route}" data-help-link ${destination}>${esc('前往'+pageNames[route])}${icon('arrow')}</a>`;
}
function helpFocusTargetIsVisible(target) {
  return target && !target.disabled && target.getAttribute('aria-disabled')!=='true' &&
    !target.closest('[inert],[hidden],dialog:not([open])') && target.getClientRects().length;
}
function focusHelpControl(target) {
  if (target.tabIndex<0 && !target.hasAttribute('tabindex')) target.tabIndex=-1;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'center',behavior:'instant'});
}
// A cross-page guide link can locate its control only on the requested navigation.
let helpDestinationFocus = null;
function finishHelpNavigation() {
  const intent=helpDestinationFocus;
  if (!intent || state.routeVersion<intent.version) return;
  helpDestinationFocus=null;
  if (!state.connected || state.routeVersion!==intent.version || state.workspaceId!==intent.workspace ||
      state.routeHash!==intent.hash || location.hash!==intent.hash) return;
  requestAnimationFrame(()=>{
    if (state.routeVersion!==intent.version || location.hash!==intent.hash || $('dialog[open]') ||
        ![document.body,$('#content')].includes(document.activeElement)) return;
    const target=$(intent.selector);
    if (helpFocusTargetIsVisible(target)) focusHelpControl(target);
  });
}
function renderHelpPages() {
  const context = helpSession.topic;
  $('#help-topics').innerHTML = helpTopics.map(topic=>`
    ${topic.group?`<p>${topic.group}</p>`:''}
    <button type="button" data-help-topic="${topic.id}" aria-controls="help-reading" tabindex="-1">
      ${helpIcon(topic)}<span>${esc(helpTitle(topic))}</span>${topic.id===context?'<i aria-label="当前页面" title="当前页面"></i>':''}
    </button>`).join('');
  $('#help-pages').innerHTML = helpTopics.filter(t=>t.articles).map(topic=>`
    <section data-help-page="${topic.id}" hidden>
      <h3 tabindex="-1">${topic.id==='start'?'从一个任务开始':esc(helpTitle(topic))}</h3>
      <ol class="help-list">${topic.articles.map(article=>`
        <li tabindex="-1"><div><strong>${esc(article.title)}</strong><p>${esc(article.body)}</p>
          ${article.code?`<code>${esc(article.code)}</code>`:''}${helpDestination(article,topic.id)}
        </div></li>`).join('')}</ol>
    </section>`).join('');
  $$('.help-shortcuts>div',helpDialog).forEach(row=>row.tabIndex=-1);
}
function helpTopicsExpanded(open) {
  $('#help-topics-toggle').setAttribute('aria-expanded',String(open));
}
function showHelpTopic(id, index = null, focus = true) {
  const session = helpSession;
  session.topic = id;
  const topic = helpTopics.find(t=>t.id===id);
  const fromSearch = index!==null;
  $('#help-back').hidden = !fromSearch;
  $('#help-results').hidden = true;
  $('#help-browse').hidden = false;
  $('#help-topic-label').textContent = '全部主题 · '+helpTitle(topic);
  helpTopicsExpanded(false);
  for (const button of $$('[data-help-topic]')) {
    const current = button.dataset.helpTopic === id;
    button.tabIndex = current ? 0 : -1;
    if (current) button.setAttribute('aria-current','true');
    else button.removeAttribute('aria-current');
  }
  for (const page of $$('[data-help-page]')) page.hidden = page.dataset.helpPage !== id;
  const page = $('[data-help-page]:not([hidden])',helpReading);
  $$('.help-located',helpReading).forEach(row=>row.classList.remove('help-located'));
  const target = fromSearch ? $$('.help-list>li,.help-shortcuts>div',page)[index] : $('h3',page);
  $('[data-help-topic][aria-current]')?.scrollIntoView({block:'nearest',behavior:'instant'});
  helpReading.scrollTop = 0;
  if (focus) target.focus({preventScroll:true});
  if (fromSearch) {
    target.classList.add('help-located');
    target.scrollIntoView({block:'start',behavior:'instant'});
  }
}
function renderHelpSearch(restore = false) {
  const session = helpSession;
  if (!session || !helpDialog.open) return;
  const query = helpSearch.value.trim();
  $('#help-clear').hidden = !helpSearch.value;
  if (!restore && session.query===query && $('#help-back').hidden) return;
  if (!session.query && query) {
    session.origin = session.topic;
    session.readingTop = helpReading.scrollTop;
  }
  session.query = query;
  if (!query) {
    $('#help-count').textContent='';
    $('#help-hits').replaceChildren();
    showHelpTopic(session.origin || session.topic,null,false);
    helpReading.scrollTop = session.readingTop || 0;
    session.origin = null;
    return;
  }
  $('#help-browse').hidden = true;
  $('#help-back').hidden = true;
  $('#help-results').hidden = false;
  const matches = helpMatches(query);
  $('#help-count').textContent = matches.length ? '找到 '+matches.length+' 条说明' : '没有找到相关说明';
  const list = $('#help-hits');
  list.innerHTML = matches.length ? matches.map(({topic,index,title,body,words},position)=>{
    return `<button type="button" data-help-hit="${topic.id}" data-index="${index}" tabindex="${position===0?0:-1}">
      <span><strong>${helpMarkedText(title,words)}</strong><small>${helpMarkedText(helpTitle(topic),words)}</small><span>${helpMarkedText(body,words,true)}</span></span>${icon('arrow')}
    </button>`;
  }).join('') : '<p>试试更短的关键词，如「派发」「归档」或「快捷键」。</p><button type="button" class="button secondary" data-help-reset>查看全部主题</button>';
  list.scrollTop = restore ? session.top : 0;
  if (restore) focusHelpChoice($$('[data-help-hit]')[session.position] || helpSearch);
}
function focusHelpChoice(target) {
  if (target.hasAttribute('data-help-hit')) {
    $('[data-help-hit][tabindex="0"]').tabIndex=-1;
    target.tabIndex=0;
  }
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest',behavior:'instant'});
}
function openHelp(opener = document.activeElement, query = '') {
  if (document.querySelector('dialog[open]')) return;
  helpSession = {opener:helpFocusTarget(opener),route:location.hash,topic:helpContext(),workspace:state.workspaceId};
  renderHelpPages();
  helpSearch.value = query;
  helpDialog.showModal();
  $('#help-topics').scrollTop=0;
  helpReading.scrollTop = 0;
  renderHelpSearch();
  helpSearch.focus({preventScroll:true});
}
function leaveHelp() {
  helpSession = null;
  if (helpDialog.open) helpDialog.close();
}
function clearHelpQuery() {
  helpSearch.value = '';
  helpSearch.focus({preventScroll:true});
  renderHelpSearch();
}
function chooseHelpMatch(row) {
  helpSession.top = $('#help-hits').scrollTop;
  helpSession.position = $$('[data-help-hit]').indexOf(row);
  showHelpTopic(row.dataset.helpHit, Number(row.dataset.index));
}
helpDialog.addEventListener('click',event=>{
  const button = event.target.closest('button,a');
  if (!button || !helpSession) return;
  const data = button.dataset;
  if (button.id === 'help-topics-toggle') {
    const open = button.getAttribute('aria-expanded')!=='true';
    helpTopicsExpanded(open);
    if (open) focusHelpChoice($('[data-help-topic][aria-current]'));
  }
  if (button.id === 'help-clear' || button.hasAttribute('data-help-reset')) clearHelpQuery();
  if (button.id === 'help-back') renderHelpSearch(true);
  if (data.helpTopic) {
    helpSearch.value = '';helpSession.query = '';helpSession.origin=null;$('#help-clear').hidden=true;
    $('#help-hits').replaceChildren();
    showHelpTopic(data.helpTopic);
  }
  if (data.helpHit && !state.composing && helpSearch.value.trim()===helpSession.query) chooseHelpMatch(button);
  if (button.hasAttribute('data-help-link') && !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    if (data.helpDestination) helpDestinationFocus={
      selector:data.helpDestination,workspace:state.workspaceId,version:state.routeVersion+1,hash:button.hash
    };
    leaveHelp();
  }
  if (data.helpFocus) {
    const target=$(data.helpFocus);
    if (!helpFocusTargetIsVisible(target)) {helpDialog.close();return;}
    leaveHelp();
    focusHelpControl(target);
  }
  if (button.hasAttribute('data-help-command')) {
    const opener=helpFocusTarget(helpSession.opener);
    leaveHelp();opener?.focus({preventScroll:true});startCommandSearch();
  }
});
helpSearch.addEventListener('input',event=>{if (!event.isComposing) renderHelpSearch();});
helpSearch.addEventListener('compositionend',()=>renderHelpSearch());
helpDialog.addEventListener('keydown',event=>{
  if (!helpSession || event.defaultPrevented || event.isComposing || state.composing || event.keyCode===229 ||
      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const current=event.target, key=event.key;
  if (key==='Enter' && (event.repeat || helpSearch.value.trim()!==helpSession.query)) {
    event.preventDefault();return;
  }
  if (key==='Escape') {
    const menu=$('#help-topics-toggle');
    if (menu.getAttribute('aria-expanded')==='true' && menu.getClientRects().length) {
      event.preventDefault();helpTopicsExpanded(false);menu.focus();
    } else if (!$('#help-back').hidden) {
      event.preventDefault();renderHelpSearch(true);
    } else if (helpSearch.value) {
      event.preventDefault();clearHelpQuery();
    }
    return;
  }
  const topic=current.hasAttribute('data-help-topic');
  const results=!$('#help-results').hidden;
  if (current===helpSearch && key==='Enter' && !$('#help-back').hidden) {
    event.preventDefault();renderHelpSearch(true);return;
  }
  if (current===helpSearch && key==='Enter' && results) {
    event.preventDefault();
    const first=$('[data-help-hit]');
    if (first) chooseHelpMatch(first);
    return;
  }
  if (!topic && current!==helpSearch && !current.hasAttribute('data-help-hit')) return;
  if (current===helpSearch && !results && key==='ArrowDown') {
    event.preventDefault();
    const menu=$('#help-topics-toggle');
    focusHelpChoice(menu.getClientRects().length ? menu : $('[data-help-topic][aria-current]'));return;
  }
  if (!topic && !results) return;
  const rows=$$(topic?'[data-help-topic]':'[data-help-hit]');
  const index=rows.indexOf(current);
  if (!rows.length) return;
  let next;
  if (key==='ArrowDown') next=rows[Math.min(rows.length-1,index+1)];
  if (key==='ArrowUp' && index>=0) next=rows[index-1] || helpSearch;
  if (index>=0 && key==='Home') next=rows[0];
  if (index>=0 && key==='End') next=rows.at(-1);
  if (next) {event.preventDefault();focusHelpChoice(next);}
});
async function startTaskFromHelp() {
  const opener = helpFocusTarget(helpSession?.opener);
  const route = location.hash, workspace = state.workspaceId;
  helpSession = null;
  document.getElementById('help-dialog').close();
  // The task's loading state temporarily disables its opener. Native dialog
  // restoration therefore cannot reliably return to it after cancelling.
  return newTask({}, opener, () => {
    const session = taskJourney.editorSession;
    document.getElementById('create-dialog').addEventListener('close', () => {
      if (session === taskJourney.editorSession && route === location.hash && workspace === state.workspaceId && !document.querySelector('dialog[open]')) {
        helpFocusTarget(opener)?.focus({preventScroll: true});
      }
    }, {once: true});
  });
}
helpDialog.addEventListener('close', () => {
  if (helpDialog.open) return;
  const session = helpSession;
  helpSession = null;
  helpSearch.value = '';
  document.getElementById('help-count').textContent='';
  document.getElementById('help-hits').replaceChildren();
  if (state.compositionTarget===helpSearch) { state.compositionTarget=null;state.composing=false; }
  if (session && session.route === location.hash && session.workspace===state.workspaceId && !document.querySelector('dialog[open]')) {
    helpFocusTarget(session.opener)?.focus({preventScroll: true});
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== '?' || event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || state.composing || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target;
  if (target.isContentEditable || target.closest?.('input,textarea,select,[role="textbox"],[role="combobox"]') || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  openHelp(target);
});

// Match the visible hints and assistive shortcut metadata to the host platform.
const helpMacPlatform = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgentData?.platform || navigator.platform || '');
document.querySelectorAll('[data-shortcut-modifier]').forEach(key => { key.textContent = helpMacPlatform ? '⌘' : 'Ctrl'; });
const helpCommandTrigger = document.querySelector('[data-action="command"]');
helpCommandTrigger.setAttribute('aria-keyshortcuts', (helpMacPlatform ? 'Meta' : 'Control') + '+K');
helpCommandTrigger.title = '搜索与命令（' + (helpMacPlatform ? '⌘ K' : 'Ctrl K') + '）';
