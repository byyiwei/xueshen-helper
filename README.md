# 学神助手

帮大学生从网课里解放出来的油猴脚本。视频自动播放、自动切换任务点，作业和考试用题库加 AI 兜底作答，覆盖超星学习通、知到智慧树、雨课堂等 16 个网课平台。

官网：https://xs.openget.cn/

## 关于这个仓库

本仓库只开源**油猴脚本本身**和**脚本介绍**，不包含学神助手的网站、后端和管理后台。

- `scripts/xueshen-gf.js`：油猴 / GreasyFork 版
- `scripts/xueshen-sc.js`：脚本猫（ScriptCat）版
- `scripts/version.json`：版本清单，脚本内部检查更新用
- `docs/script-intro.md`：脚本完整介绍、支持平台与更新日志
- `docs/scriptcat-intro.md`：脚本猫平台用的精简介绍

另外两个学校门户的辅助脚本：

- `scripts/jdz-art-study-helper.user.js`
- `scripts/jiangxi-open-university-helper.user.js`

## 安装

到官网 https://xs.openget.cn/ 按提示安装；也可以把 `scripts/` 里的脚本文件拖进油猴（Tampermonkey）或脚本猫。

## 更新

脚本头部有 `@updateURL` 和 `@downloadURL`，指向本仓库 `main` 分支的脚本文件，油猴和脚本猫会自动检查更新；GreasyFork 也会从这里自动同步。

## 说明

脚本仅供学习交流使用，请遵守所在平台的服务条款。
