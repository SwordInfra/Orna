import SwiftUI
import WebKit

/// The verification page receives no name, email, password or app credentials.
/// It can only return a single challenge response to its presenting button.
@MainActor
struct VerificationButton: View {
    let title: String
    let onVerified: @MainActor (String) -> Void
    @State private var presented = false
    @State private var attempt = UUID()
    @State private var failed = false

    var body: some View {
        Button(title) {
            attempt = UUID()
            failed = false
            presented = true
        }
        .buttonStyle(OrnaActionStyle())
        .sheet(isPresented: $presented) {
            NavigationStack {
                Group {
                    if failed {
                        VStack(spacing: 16) {
                            Text("安全验证未完成，请重试。")
                            Button("重新验证") {
                                attempt = UUID()
                                failed = false
                            }
                        }
                    } else {
                        ZStack {
                            ProgressView().accessibilityLabel("正在加载安全验证")
                            ChallengePage { [attempt] proof in
                                guard presented, attempt == self.attempt, !failed else { return }
                                guard let proof else {
                                    failed = true
                                    return
                                }
                                presented = false
                                onVerified(proof)
                            }
                            .id(attempt)
                        }
                    }
                }
                .navigationTitle("安全验证")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") { presented = false }
                    }
                }
            }
            .presentationDetents([.height(290), .medium])
        }
    }
}

private struct ChallengePage: UIViewRepresentable {
    static let url = URL(string: "https://swordlab.dev/account/verification/")!
    static let channel = "accountVerification"
    let completion: @MainActor (String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(completion) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(context.coordinator, name: Self.channel)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.allowsLinkPreview = false
        context.coordinator.start()
        view.load(URLRequest(url: Self.url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 25))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.invalidate()
        view.configuration.userContentController.removeScriptMessageHandler(forName: channel)
        view.navigationDelegate = nil
        view.stopLoading()
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        private var completion: (@MainActor (String?) -> Void)?
        private var timeout: Task<Void, Never>?

        init(_ completion: @escaping @MainActor (String?) -> Void) { self.completion = completion }

        func start() {
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(90)) } catch { return }
                self?.finish(nil)
            }
        }

        func invalidate() {
            timeout?.cancel()
            completion = nil
        }

        private func finish(_ value: String?) {
            let notify = completion
            invalidate()
            notify?(value)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let frame = action.targetFrame, let url = action.request.url else { return .cancel }
            if frame.isMainFrame {
                guard url == ChallengePage.url else { finish(nil); return .cancel }
                return .allow
            }
            let widget = url.scheme == "https" && url.host == "challenges.cloudflare.com" && url.port == nil
            return widget || url.absoluteString == "about:blank" || url.absoluteString == "about:srcdoc" ? .allow : .cancel
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async -> WKNavigationResponsePolicy {
            guard navigationResponse.isForMainFrame else { return .allow }
            guard let response = navigationResponse.response as? HTTPURLResponse,
                  response.url == ChallengePage.url, response.statusCode == 200,
                  response.mimeType == "text/html" else {
                finish(nil)
                return .cancel
            }
            return .allow
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == ChallengePage.channel, message.frameInfo.isMainFrame,
                  message.webView?.url == ChallengePage.url,
                  message.frameInfo.securityOrigin.host == "swordlab.dev",
                  message.frameInfo.securityOrigin.protocol == "https" else { return }
            guard let proof = message.body as? String, (1...2048).contains(proof.utf8.count) else {
                finish(nil)
                return
            }
            finish(proof)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            finish(nil)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            finish(nil)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(nil) }
    }
}
