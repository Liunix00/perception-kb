# WMIND 研究 Skill 源文件

这里是六个 Skill 的源（版本管理用）：

- wmind-scope、wmind-evidence、wmind-trace、wmind-write、wmind-review、wmind-kb-apply

安装位置是项目级 `<工作区根>/.minimax/skills/<name>/`，与本目录内容一致。改动后逐文件复制过去即可；
不要对已存在的目标目录用 `Copy-Item -Recurse`，那会复制出 `<name>/<name>` 嵌套副本。

校验：

    node "C:/Users/FreeMan/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js" "<本目录下某个 Skill 的绝对路径>"

对外契约与运行说明见工作区 `docs/02-WMIND-研究Skill交付说明.md` 与 `docs/01-WMIND-CLI交付说明.md`。
