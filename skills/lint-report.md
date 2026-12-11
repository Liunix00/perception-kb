# WMIND 研究 Skill lint 结果

- 生成时间：2026-12-11T01:19:51.159Z
- 命令：`node "C:/Users/FreeMan/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js" "<Skill 绝对目录>"`
- 范围：仓库源 `G:\MINIMAX\WMIND\perception-kb\skills\<name>`；安装副本 `G:\MINIMAX\WMIND\.minimax\skills\<name>` 与源逐文件 SHA-256 一致（13 个文件，0 差异）。

## 结论

六个全部通过（`✓ All checks passed`），无 `[WARN]`、无 `[FAIL]`，退出码均为 0。

| Skill | 正文行数 | references | 退出码 |
| --- | --- | --- | --- |
| `wmind-scope` | 60 | 2 | 0 |
| `wmind-evidence` | 59 | 1 | 0 |
| `wmind-trace` | 63 | 0 | 0 |
| `wmind-write` | 56 | 1 | 0 |
| `wmind-review` | 50 | 1 | 0 |
| `wmind-kb-apply` | 68 | 1 | 0 |

## 逐个原始输出

### wmind-scope

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-scope

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-scope" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 60 lines (limit 500)
[OK]   no forbidden files in skill directory
[OK]   all 2 references/*.md links resolve

✓ All checks passed
```

### wmind-evidence

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-evidence

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-evidence" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 59 lines (limit 500)
[OK]   no forbidden files in skill directory
[OK]   all 1 references/*.md links resolve

✓ All checks passed
```

### wmind-trace

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-trace

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-trace" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 63 lines (limit 500)
[OK]   no forbidden files in skill directory

✓ All checks passed
```

### wmind-write

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-write

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-write" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 56 lines (limit 500)
[OK]   no forbidden files in skill directory
[OK]   all 1 references/*.md links resolve

✓ All checks passed
```

### wmind-review

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-review

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-review" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 50 lines (limit 500)
[OK]   no forbidden files in skill directory
[OK]   all 1 references/*.md links resolve

✓ All checks passed
```

### wmind-kb-apply

```text
Linting skill at: G:\MINIMAX\WMIND\perception-kb\skills\wmind-kb-apply

[OK]   SKILL.md exists
[OK]   frontmatter parsed
[OK]   name "wmind-kb-apply" is valid kebab-case and matches directory
[OK]   description contains trigger hint
[OK]   no forbidden frontmatter keys
[OK]   body is 68 lines (limit 500)
[OK]   no forbidden files in skill directory
[OK]   all 1 references/*.md links resolve

✓ All checks passed
```

