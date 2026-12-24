// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "OrnaCore", platforms: [.iOS(.v17), .macOS(.v13)], targets: [
    .target(name: "OrnaCore", path: "Core"),
    .testTarget(name: "OrnaCoreTests", dependencies: ["OrnaCore"], path: "Tests")
])
