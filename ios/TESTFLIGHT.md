# Orna 的 TestFlight 内测

仅用于 App Store Connect 团队内部测试。GitHub 预发布只记录版本和源码，不添加 IPA。此流程从已经通过 CI 的同一 Git 树重新归档，用 Apple Distribution 签名。不要将 Apple 账户密码、私钥、证书或描述文件提交到仓库、Issue、聊天或构建日志。

模拟器验收和签名流程均使用 `xcode-27` 运行器。构建前检查 Xcode 和 iPhoneOS SDK 版本均达到 27。设备构建和签名归档分别检查主应用与分享扩展的 SDK 和最低系统版本，仍支持 iOS 17.0。遇到旧 SDK 时先修正运行环境，不降低检查标准。

## 一次性配置

1. 在 [Apple Developer](https://developer.apple.com/account/resources/identifiers/list) 注册明确的 App ID `dev.swordlab.orna`。在 [App Store Connect](https://appstoreconnect.apple.com/apps) 新建或打开对应的 iOS App，确认协议已签署。
2. 如果此版本带有分享扩展，注册扩展 ID `dev.swordlab.orna.Share`。为主应用和扩展都启用 App Groups，选择同一个 `group.dev.swordlab.orna`。扩展随主应用安装。
3. 导出带私钥的 Apple Distribution 证书为受密码保护的 P12。为每个 ID 分别生成 [App Store Connect 描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)，选择同一张分发证书。启用 App Groups 后重新生成主应用的描述文件。
4. 在 [用户和访问 → 集成](https://developer.apple.com/help/app-store-connect/get-started/app-store-connect-api/) 申请 API 访问，生成具有构建上传权限的专用团队密钥（Developer 角色即可），保存 Issuer ID、Key ID 和仅可下载一次的 P8 私钥。核对团队密钥的访问范围。
5. 在 [仓库 Environments](https://github.com/SwordInfra/Orna/settings/environments) 新建 `ios-testflight`，部署来源仅允许分支 `main`，不允许标签。支持审批时设置必需审核人。确认保护规则生效后再配置环境变量及环境密钥，避免将凭据暴露给普通 PR。

| 类型 | 名称 | 值 |
| --- | --- | --- |
| Variable | IOS_TEAM_ID | Apple Developer 会员资料中的 Team ID |
| Variable | ASC_KEY_ID | App Store Connect 团队密钥 ID |
| Variable | ASC_ISSUER_ID | 颁发者 ID |
| Secret | ASC_PRIVATE_KEY_BASE64 | P8 文件的 Base64 |
| Secret | IOS_DISTRIBUTION_P12_BASE64 | P12 文件的 Base64 |
| Secret | IOS_DISTRIBUTION_PASSWORD | 导出 P12 时的密码原文 |
| Secret | IOS_PROFILE_BASE64 | 主应用 mobileprovision 文件的 Base64 |
| Secret | IOS_SHARE_PROFILE_BASE64 | 含扩展版本需要对应扩展的 mobileprovision 文件的 Base64 |

在可信环境直接将文件的 Base64 放入对应环境密钥。Base64 可逆，避免使用在线转换服务。GitHub 托管的临时 macOS 运行器在任务结束时销毁，脚本另行清理本次安装的配置文件、临时钥匙串与密钥。

主应用的 `App/PrivacyInfo.xcprivacy` 声明外观与阅读偏好使用应用私有的 UserDefaults。核对 App Store Connect 的隐私披露时应包括与账号关联的最近阅读、页码、阅读状态和每日阅读秒数。每次变更数据收集范围或引入需要声明用途的 API 时，重新审查隐私清单与 App Store Connect 的隐私披露。

## 加密使用声明

Orna 通过系统框架使用 HTTPS、钥匙串和摘要，也随包提供 PDF.js 的标准 PDF 解密实现，用于打开有密码的文档。当前仅在 TestFlight 内测，不在法国 App Store 上架。按 Apple 的[文稿要求](https://developer.apple.com/cn/help/app-store-connect/reference/app-information/export-compliance-documentation-for-encryption/)，主应用在 `project.yml` 中将 [ITSAppUsesNonExemptEncryption](https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption) 设为布尔值 `false`，表示当前加密用途无需向 Apple 提交证明文稿。更换加密实现、引入新的加密依赖或调整分发范围时，须重新核对这项声明。

已上传的构建不会随配置更新。若旧构建显示“缺少出口合规证明”，在 [TestFlight 中管理该构建](https://developer.apple.com/cn/help/app-store-connect/test-a-beta-version/provide-export-compliance-information-for-beta-builds/)，按实际算法和分发地区回答，页面确认无须文稿后保存。

## 分发和验收

1. 打开 [Orna iOS · TestFlight Internal Only](https://github.com/SwordInfra/Orna/actions/workflows/ios-testflight.yml)，选择 `main`，填入已发布的 `ios-vX.Y.Z` 标签和该版本未使用过的正整数构建号。首次可使用工程中的构建号，重发前先检查 Apple 已收到哪些构建。`ios-v1.0.1` 不包含分享扩展或新增的隐私清单，可用于流程预检。真机验收优先选择已合入分享扩展及隐私清单的新版标签。
2. 默认关闭上传。Linux 会核对预发布、标签、已合入 main 的独立发布 PR、精确 Git 树、两项 validate、Reader、模拟器和全部检查结果，随后生成 Reader 资源。此步骤无 Apple 凭据，不验证真实签名。成功后按需勾选上传再运行，确认待签名版本并按环境规则审批。
3. macOS 步骤检查描述文件、版本、签名和 App Group。归档成功后，使用 [TestFlight Internal Only](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases/) 上传。上传操作不会提交 App Store 审核。若网络中断，先核对 App Store Connect，避免重复上传。
4. 等待 Apple 处理完成，按实际情况填写出口合规信息。打开 App → TestFlight → [内部测试](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/)，创建内部组，添加自己的团队账号和构建。可为后续内部构建启用自动分发。用 iPhone 和 iPad 上的 TestFlight 接受邀请并安装。记录系统版本、构建号和真机结果至 [#391](https://github.com/SwordInfra/Orna/issues/391)，继续执行 [#363](https://github.com/SwordInfra/Orna/issues/363) 的跨端验证。

常见失败包括构建号重复、描述文件过期、团队 ID 或 App Group 不一致、缺少扩展凭据。更正后重新运行。若上传结果不明，先核实 Apple 构建状态，已接收的版本不要用同一构建号重发。
