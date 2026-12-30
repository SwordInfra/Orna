import SwiftUI

@MainActor
struct LoginView: View {
    @ObservedObject var model: MobileModel

    private enum Field { case name, email, password }
    @FocusState private var focus: Field?
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var revealPassword = false
    @State private var resent = false

    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var displayName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var open: Bool { model.admissionMode == .open }
    private var registering: Bool { model.accountStep == .register }

    var body: some View {
        AccountLayout(step: model.accountStep) {
            if model.accessDenied {
                accessNotice
            } else {
                switch model.accountStep {
                case .login: login
                case .apply: application
                case .submitted(let existing): submitted(existingAccount: existing)
                case .register: registration
                case .verify: verification
                case .activate: activation
                case .sync(let offer): sync(offer)
                }
            }
        }
        .privacySensitive()
        .disabled(model.busy)
        .task {
            if !model.hasSavedSession { await model.loadAdmission() }
        }
        .onChange(of: model.accountStep) { _, step in
            resetForm()
            if step == .apply, !model.accountEmail.isEmpty { email = model.accountEmail }
        }
        .onChange(of: model.accessDenied) { _, denied in
            if denied {
                resetForm()
                email = ""
            }
        }
    }

    private func resetForm() {
        focus = nil
        name = ""
        password = ""
        revealPassword = false
        resent = false
    }

    @ViewBuilder private var login: some View {
        heading("欢迎回来", "登录 SwordLab，接着上次的进度阅读。")
        fields
        error
        primary("登录", action: signIn)
        if !model.hasSavedSession {
            if open {
                link("还没有账号？创建账号", "register", to: .register)
            } else {
                link("还没有账号？申请体验", "apply", to: .apply)
                link("已收到邀请？创建账号", "register", to: .register)
            }
        }
    }

    @ViewBuilder private var application: some View {
        heading("申请体验 Orna", "Orna 目前采用邀请制。请留下常用邮箱，邀请将通过邮件发送。")
        fields
        verificationButton
        if model.accountEmail.isEmpty { link("已收到邀请", "register", to: .register) }
        link("返回登录", "login", to: .login)
    }

    @ViewBuilder private func submitted(existingAccount: Bool) -> some View {
        heading("申请已提交", existingAccount ? "收到邀请后，请用此邮箱登录并激活 Orna。" : "收到邀请后，请用此邮箱注册或登录。")
        detail("checkmark.circle.fill", model.accountEmail)
        primary("返回登录") { model.showAccount(.login) }
        if !existingAccount { link("已收到邀请？创建账号", "register", to: .register) }
    }

    @ViewBuilder private var registration: some View {
        heading("创建 SwordLab 账号", open ? "使用常用邮箱注册，验证后即可激活 Orna。" : "请使用收到 Orna 邀请的邮箱注册。")
        fields
        caption("通过 SwordLab 安全页面注册 · 密码至少 12 位")
        verificationButton
        link("已有账号，去登录", "login", to: .login)
    }

    @ViewBuilder private var verification: some View {
        heading(resent ? "已请求发送验证邮件" : "请验证邮箱",
                resent ? "请查看收件箱或垃圾邮件。邮箱已验证的用户可直接登录。" : "打开邮件中的验证链接，完成后返回 Orna 激活账号。")
        detail("envelope", model.accountEmail)
        error
        primary("已验证，激活 Orna") {
            resent = false
            Task { await model.activateOrna() }
        }
        if !resent {
            Button("重新发送验证邮件") {
                Task {
                    await model.resendVerification()
                    resent = model.errorMessage == nil && model.accountStep == .verify
                }
            }
            .buttonStyle(AccountLinkStyle())
            .accessibilityIdentifier("account.resend")
        }
        link("已有账号，去登录", "login", to: .login)
    }

    @ViewBuilder private var activation: some View {
        heading("激活 Orna", "使用已验证的 SwordLab 账号激活 Orna。")
        detail("envelope", model.accountEmail)
        error
        primary("激活 Orna") { Task { await model.activateOrna() } }
        if !open { link("申请体验", "apply", to: .apply) }
        link("返回登录", "login", to: .login)
    }

    @ViewBuilder private func sync(_ offer: SyncOffer) -> some View {
        heading("开启云同步", "Orna 已激活。开启后，可在手机、iPad 和浏览器间接着读。")
        VStack(spacing: 10) {
            detail("checkmark.circle.fill", "书架、阅读进度与时长")
            detail("circle", "本地 PDF 原件默认不上传")
        }
        caption(offer.trialActive ? "\(model.accountEmail) · 7 天 Pro 试用已开始" : model.accountEmail)
        error
        primary("开启同步并进入书架") { Task { await model.enableCloudSync() } }
        link("暂不开启，返回登录", "login", to: .login)
    }

    @ViewBuilder private var accessNotice: some View {
        heading("当前账号没有云同步权益", model.errorMessage ?? "需要有效的 Plus 或 Pro 云同步权益，才能在此设备上打开书架。")
        primary("切换账号", id: "switch") {
            resetForm()
            email = ""
            model.showAccount(.login)
        }
    }

    private var fields: some View {
        VStack(spacing: 10) {
            if registering {
                AccountRow(icon: "person", focused: focus == .name) {
                    TextField("昵称", text: $name)
                        .textContentType(.nickname)
                        .focused($focus, equals: .name)
                        .submitLabel(.next)
                        .onSubmit { focus = .email }
                        .accessibilityIdentifier("account.name")
                }
            }
            AccountRow(icon: "envelope", focused: focus == .email) {
                TextField("邮箱", text: $email)
                    .textContentType(model.accountStep == .login ? .username : .emailAddress)
                    .keyboardType(.emailAddress)
                    .focused($focus, equals: .email)
                    .submitLabel(model.accountStep == .apply ? .done : .next)
                    .onSubmit { focus = model.accountStep == .apply ? nil : .password }
                    .accessibilityIdentifier("account.email")
            }
            if model.accountStep != .apply {
                AccountRow(icon: "lock", focused: focus == .password) {
                    Group {
                        if revealPassword {
                            TextField("密码", text: $password)
                        } else {
                            SecureField("密码", text: $password)
                        }
                    }
                    .textContentType(registering ? .newPassword : .password)
                    .focused($focus, equals: .password)
                    .submitLabel(registering ? .done : .go)
                    .onSubmit {
                        if registering { focus = nil }
                        else { signIn() }
                    }
                    .accessibilityIdentifier("account.password")
                    Button {
                        revealPassword.toggle()
                        focus = .password
                    } label: {
                        Image(systemName: revealPassword ? "eye.slash" : "eye")
                            .frame(width: 44, height: 44)
                            .foregroundStyle(OrnaStyle.muted)
                    }
                    .padding(.trailing, -8)
                    .accessibilityLabel(revealPassword ? "隐藏密码" : "显示密码")
                    .accessibilityIdentifier("account.reveal")
                }
            }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    }

    private var invalidField: String? {
        if registering, !name.isEmpty, !AccountForm.validName(displayName) { return "昵称需为 2 至 64 个字符。" }
        if !email.isEmpty, !AccountForm.validEmail(address) { return "请输入有效的邮箱地址。" }
        if registering, !password.isEmpty, !AccountForm.validPassword(password) { return "密码需为 12 至 128 个字符。" }
        return nil
    }

    @ViewBuilder private var verificationButton: some View {
        let warning = invalidField
        let valid = warning == nil && !address.isEmpty && (!registering || (!displayName.isEmpty && !password.isEmpty))
        if let warning { feedback(warning) }
        else { error }
        VerificationButton(title: registering ? "创建账号" : "提交申请") { proof in
            guard valid, !model.busy else { return }
            focus = nil
            revealPassword = false
            if registering {
                Task { await model.register(name: displayName, email: address, password: password, proof: proof) }
            } else {
                Task { await model.apply(email: address, proof: proof) }
            }
        }
        .disabled(!valid)
        .opacity(valid ? 1 : 0.45)
        .padding(.top, 20)
        .padding(.bottom, 8)
        .accessibilityIdentifier("account.primary")
    }

    private func signIn() {
        guard !model.busy else { return }
        guard !address.isEmpty, !password.isEmpty else {
            model.errorMessage = "请输入邮箱和密码。"
            focus = address.isEmpty ? .email : .password
            return
        }
        focus = nil
        revealPassword = false
        Task { await model.signIn(email: address, password: password) }
    }

    private func heading(_ title: String, _ subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.title2.bold())
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .font(.subheadline)
                .foregroundStyle(OrnaStyle.muted)
                .lineSpacing(5)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.vertical, 20)
    }

    private func detail(_ icon: String, _ value: String) -> some View {
        AccountRow(icon: icon) {
            Text(value)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, 12)
        }
    }

    private func caption(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(OrnaStyle.muted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.top, 10)
    }

    @ViewBuilder private var error: some View {
        if let message = model.errorMessage { feedback(message) }
    }

    private func feedback(_ message: String) -> some View {
        Text(message)
            .font(.footnote)
            .foregroundStyle(.red)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 12)
            .accessibilityIdentifier("account.error")
    }

    private func primary(_ title: String, id: String = "primary", action: @escaping () -> Void) -> some View {
        Button(action: action) {
            if model.busy { ProgressView().accessibilityLabel(title) }
            else { Text(title).multilineTextAlignment(.center) }
        }
        .buttonStyle(OrnaActionStyle())
        .padding(.top, 20)
        .padding(.bottom, 8)
        .accessibilityIdentifier("account.\(id)")
    }

    private func link(_ title: String, _ id: String, to step: AccountStep) -> some View {
        Button(title) {
            if step != .login, !model.accountEmail.isEmpty { email = model.accountEmail }
            model.showAccount(step)
        }
        .buttonStyle(AccountLinkStyle())
        .accessibilityIdentifier("account.\(id)")
    }
}
