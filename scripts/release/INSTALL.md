# Agent Framework 本机安装

本包适用于配有 Python 3.11 或更高版本、venv、pip 和 POSIX shell 的电脑。工作台仅监听本机回环地址。业务工具使用模拟数据。初次体验可在创建智能体时选择「离线模拟」。

## 安装和启动

解压后进入含有 `release.json` 的目录。macOS 可先运行 `shasum -a 256 -c SHA256SUMS` 核对文件，在 Linux 上可使用 `sha256sum -c SHA256SUMS`。

```sh
sh scripts/install.sh
sh scripts/start.sh
```

安装脚本创建 `.venv` 并安装包内的 wheel 和 PyYAML 6.0.3。默认从 pip 配置的来源获取 PyYAML。使用离线环境时，请先准备与本机平台和 Python 版本匹配的 PyYAML wheel，运行以下命令代替安装步骤。

```sh
PIP_NO_INDEX=1 PIP_FIND_LINKS="/path/to/wheelhouse" sh scripts/install.sh
```

启动后用桌面浏览器打开 [本地工作台](http://127.0.0.1:8787)，按 Ctrl+C 停止服务。可用 `AGENT_PORT` 更换端口。用 `PYTHON` 指定安装解释器，或在安装和启动时都用 `AGENT_VENV_DIR` 指定同一个绝对路径。

## 在新版本中继续使用已有数据

停服前先在原浏览器单独备份消息草稿、常用筛选和计划草稿。这些浏览器记录不包含在服务端备份中。在「每日任务」点「草稿备份与恢复」，勾选计划草稿后下载。确认文件已保存再关闭原标签页。换浏览器后在原账号、原工作空间选择「从文件恢复」，核对后点「恢复所选」。文件含明文目标、原计划和授权选项，请妥善保管。

默认数据保存在解压目录下的 `.agent-data`，默认租户为 `local`，默认身份为 `local-user`。升级前请停止旧服务，记录旧数据目录、租户和身份，并使用旧版本备份。下面的示例使用默认虚拟环境和数据目录。

```sh
.venv/bin/python -I -m agent_framework --data-dir .agent-data backup "$HOME/agent-before-upgrade.zip"
.venv/bin/python -I -m agent_framework verify-backup "$HOME/agent-before-upgrade.zip"
```

请为每次备份选择新的文件名。ZIP 含所有租户和账号的本机核心数据，未经加密，请妥善保管。

将新版解压到独立目录并安装。用新版执行以下命令，先查清备份内容，再恢复到尚不存在的目录。若旧版本没有备份命令，请先停服并完整复制旧数据目录，保留原件，用新版的 `backup` 命令处理副本。

```sh
.venv/bin/python -I -m agent_framework verify-backup "$HOME/agent-before-upgrade.zip"
```

在 `contents.inventory.totals` 查看回复标记、收件箱、清单历史、提醒和草稿等总数。在 `contents.inventory.workspaces` 按租户和工作空间核对。每页最多 100 个空间，可在命令末尾加 `--workspace-offset 100` 查看第二页。`unavailable` 列出的项目在旧库中缺少相应表，不能按零条理解。`unassigned` 是无法匹配空间的记录数。

```sh
.venv/bin/python -I -m agent_framework restore-backup "$HOME/agent-before-upgrade.zip" "$HOME/agent-restored" &&
.venv/bin/python -I -m agent_framework verify-restore "$HOME/agent-before-upgrade.zip" "$HOME/agent-restored"
```

确认两次输出的 `valid` 都为 `true` 后再首次启动。恢复会清除旧进程的占用记录，回执中 `source_files` 和 `files` 的运行库摘要可能不同。请使用同一安装环境复核。正常启动、迁移和后续写入都会使目录偏离恢复时的状态。若核验失败，请保留现有目录和日志文件，确认备份路径，换一个新目录重新恢复和核验。

```sh
AGENT_DATA_DIR="$HOME/agent-restored" AGENT_TENANT=local AGENT_PRINCIPAL=local-user sh scripts/start.sh
```

若旧服务使用自定义租户或身份，请替换上面的默认值。后续启动时沿用相同的三个环境变量。核对工作空间和任务记录后再处置旧目录。
