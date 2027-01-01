// A separate simulator-only sender. No Orna code or custom UIActivity is linked.
import UIKit

@main
final class ProbeApp: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = ProbeScene.self
        return configuration
    }
}

final class ProbeScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = Sender()
        self.window = window
        window.makeKeyAndVisible()
    }
}

final class Sender: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
        for name in ["web", "pdf-link", "pdf-file"] {
            let button = UIButton(type: .system)
            button.accessibilityIdentifier = name
            button.setTitle("Share \(name)", for: .normal)
            button.addTarget(self, action: #selector(share(_:)), for: .touchUpInside)
            stack.addArrangedSubview(button)
        }
    }

    @objc private func share(_ sender: UIButton) {
        let url: URL
        switch sender.accessibilityIdentifier {
        case "web": url = URL(string: "https://example.invalid/article")!
        case "pdf-link": url = URL(string: "https://example.invalid/paper.pdf")!
        default:
            url = FileManager.default.temporaryDirectory.appendingPathComponent("sample.pdf")
            let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 240, height: 320))
            do {
                try renderer.writePDF(to: url) { context in
                    context.beginPage()
                    ("Share fixture" as NSString).draw(at: CGPoint(x: 20, y: 20), withAttributes: nil)
                }
            } catch {
                sender.setTitle("PDF fixture failed: \(error)", for: .normal)
                return
            }
        }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = sender
        sheet.popoverPresentationController?.sourceRect = sender.bounds
        present(sheet, animated: true)
    }
}
