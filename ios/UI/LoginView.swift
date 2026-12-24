import SwiftUI

@MainActor
struct LoginView: View {
    @ObservedObject var model: MobileModel

    private enum Field { case email, password }
    @FocusState private var focus: Field?
    @State private var email = ""
    @State private var password = ""
    @State private var revealPassword = false

    private var address: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        GeometryReader { proxy in
            let size = proxy.size
            if model.accessDenied {
                ScrollView {
                    accessNotice.frame(minHeight: size.height)
                }
            } else if size.width > 700 {
                HStack(spacing: 0) {
                    artwork
                        .frame(width: size.width * 0.52)
                        .ignoresSafeArea(.container, edges: [.top, .leading, .bottom])
                    ScrollView {
                        form(wide: true)
                            .padding(.horizontal, 36)
                            .frame(maxWidth: 450, minHeight: size.height)
                            .frame(maxWidth: .infinity)
                    }
                    .scrollDismissesKeyboard(.interactively)
                }
            } else {
                ScrollView {
                    VStack(spacing: -25) {
                        artwork.frame(height: min(375, max(175, size.height * 0.33)))
                        form(wide: false)
                            .padding(.horizontal, 28)
                            .background(OrnaStyle.card, in: RoundedRectangle(cornerRadius: 26))
                    }
                }
                .ignoresSafeArea(.container, edges: .top)
                .scrollDismissesKeyboard(.interactively)
            }
        }
        .foregroundStyle(OrnaStyle.text)
        .background((model.accessDenied ? OrnaStyle.background : OrnaStyle.card).ignoresSafeArea())
        .tint(OrnaStyle.purple)
        .onChange(of: model.accessDenied) { _, denied in
            if denied { clearFields() }
        }
    }

    private var artwork: some View {
        Color.clear
            .overlay {
                Image("Landscape")
                    .resizable()
                    .scaledToFill()
            }
            .clipped()
            .accessibilityHidden(true)
    }

    private func form(wide: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            OrnaWordmark(wide: wide)
            Text("欢迎回来")
                .font(wide ? .title.bold() : .title2.bold())
                .padding(.top, 28)
            Text("登录 SwordLab，接着上次的进度阅读。")
                .font(.subheadline)
                .foregroundStyle(OrnaStyle.muted)
                .padding(.top, 8)
            VStack(spacing: 12) {
                field(icon: "envelope", focused: focus == .email) {
                    TextField("邮箱", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .focused($focus, equals: .email)
                        .submitLabel(.next)
                        .onSubmit { focus = .password }
                }
                field(icon: "lock", focused: focus == .password) {
                    Group {
                        if revealPassword {
                            TextField("密码", text: $password)
                        } else {
                            SecureField("密码", text: $password)
                        }
                    }
                    .textContentType(.password)
                    .focused($focus, equals: .password)
                    .submitLabel(.go)
                    .onSubmit { submit() }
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
                }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .padding(.top, 29)

            if let error = model.errorMessage {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 14)
            }
            Button(action: submit) {
                if model.busy {
                    ProgressView().accessibilityLabel("正在登录")
                } else {
                    Text("登录")
                }
            }
            .buttonStyle(OrnaActionStyle())
            .padding(.top, 24)
            Text("需具备 Plus 或 Pro 云同步权益")
                .font(.caption)
                .foregroundStyle(OrnaStyle.muted)
                .frame(maxWidth: .infinity)
                .padding(.top, 19)
        }
        .padding(.vertical, 34)
        .disabled(model.busy)
    }

    private func field<Content: View>(icon: String, focused: Bool, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .foregroundStyle(OrnaStyle.muted)
                .frame(width: 20)
                .accessibilityHidden(true)
            content()
        }
        .font(.subheadline)
        .padding(.horizontal, 16)
        .frame(minHeight: 55)
        .background(OrnaStyle.field, in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(focused ? OrnaStyle.accent : .clear)
        }
    }

    private var accessNotice: some View {
        VStack(spacing: 0) {
            OrnaWordmark(wide: false)
            Text("当前账号没有云同步权益")
                .font(.title2.bold())
                .padding(.top, 36)
            Text(model.errorMessage ?? "需要有效的 Plus 或 Pro 云同步权益，才能在此设备上打开书架。")
                .font(.subheadline)
                .foregroundStyle(OrnaStyle.muted)
                .lineSpacing(6)
                .padding(.vertical, 20)
            Button("切换账号") {
                clearFields()
                model.errorMessage = nil
                model.accessDenied = false
            }
            .buttonStyle(OrnaActionStyle())
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 340)
        .padding(28)
        .frame(maxWidth: .infinity)
    }

    private func clearFields() {
        email = ""
        password = ""
        revealPassword = false
        focus = nil
    }

    private func submit() {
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
}
