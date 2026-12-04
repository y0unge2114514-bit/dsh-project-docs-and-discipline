# 0.4.3 — 报错先看编译器

模型的一种典型浪费：命令跑出 `SyntaxError` 之后，不去看报错给的行号，而是把整个文件逐字读一遍找少写的括号和失效的注释。编译器已经精确指出位置，人工扫是纯浪费。

## 新增

- **编译器优先门禁**（`lib/compiler-first.js`）：在 `tools/result` 上观察执行类工具的输出，命中语法错误就记一笔，然后拦两类动作——
  - 刚报过语法错误，下一次 `read` 一个代码文件；
  - 同一文件在没跑任何命令的情况下被读到第 3 次。
- 打回时不是只说「别读了」，而是给出该文件对应的检查命令：JS `node --check <file>`、TS `npx tsc --noEmit <file>`、Python `python -m py_compile <file>`、shell `bash -n <file>`、JSON `JSON.parse(...)` 等。
- 跑过检查命令（`node --check`、`py_compile`、`tsc`、`eslint`、`ruff`、`bash -n`、`gofmt -e`…）立即解除，不需要等下一轮。
- 两类拦截各有 **5 次**预算（`compilerFirstBlocks`），用完自动放行——门禁负责打断坏习惯，不负责把人锁死。
- 只对代码文件生效（js/mjs/cjs/jsx/ts/tsx/py/json/sh/ps1/go/rs/html/css/yaml/java/kt/c/cpp）；`TypeError`、断言失败、测试全绿不触发，读 Markdown、日志、配置说明不受影响。
- 纪律条文「报错先看编译器（强制）」进系统提示；`docs/DISCIPLINE.md` 新增 §0.10（v2.5）。

## 配置

```yaml
compilerFirstGuard: true   # 报错后不许逐字读代码；false 关闭
compilerFirstBlocks: 5     # 两类拦截各自的预算
```

## 升级提示

- **必须重启 DSH**：这是 Host 半（工具 / 门禁 / 系统提示）的改动，界面刷新不会换掉它。
- 重启后 `project_docs → status` 应显示 `host-build 20261204-1`、`build_match: match`。
- 行为变化：语法错误之后再读代码文件会多一次打回（给出检查命令），这不是故障；按提示跑检查命令即恢复。

## 自检

- `npm test`：25 套测试，458 项，0 失败。
- `node scripts/privacy-scan.mjs`：扫描 81 个文本文件，未发现隐私信息。
