import Foundation

// Dedicated headless process. Do not initialize any GUI framework or fall
// through to the application's interactive entry point, even with bad args.
let args = Array(CommandLine.arguments.dropFirst())
guard args.first == NativeActivation.origin else { exit(1) }
let application = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
exit(await NativeUpdateHost.run(application: application))
