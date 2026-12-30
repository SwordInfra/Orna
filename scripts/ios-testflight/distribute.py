"""One-shot Xcode upload. Never execute a script from the tagged checkout with credentials."""
import base64
import json
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import tempfile

APP = "dev.swordlab.orna"
SHARE = APP + ".Share"
GROUP = "group." + APP
PRIVATE = ("IOS_DISTRIBUTION_PASSWORD", "IOS_DISTRIBUTION_P12_BASE64",
           "ASC_PRIVATE_KEY_BASE64", "IOS_PROFILE_BASE64", "IOS_SHARE_PROFILE_BASE64")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def run(*args, capture=False):
    # Don't include arguments (e.g. passwords) in a subprocess exception.
    p = subprocess.run(args, stdout=subprocess.PIPE if capture else None)
    if p.returncode:
        raise RuntimeError(f"{args[0]} failed")
    return p.stdout


def check_toolchain(xcode, sdk):
    for label, value in (("Xcode", xcode), ("iPhoneOS SDK", sdk)):
        require(re.fullmatch(r"[1-9][0-9]*(?:\.[0-9]+){0,2}", value) and
                int(value.split(".")[0]) >= 27, f"Expected {label} 27 or later, got {value!r}")


def check_product(info):
    sdk = info.get("DTSDKName", "")
    require(re.fullmatch(r"iphoneos[0-9]+(?:\.[0-9]+){0,2}", sdk) and
            int(sdk[8:].split(".")[0]) >= 27, f"Unexpected device SDK {sdk!r}")
    require(info.get("MinimumOSVersion") in ("17.0", "17.0.0"), "Minimum iOS must remain 17.0")
    print(info["CFBundleIdentifier"], sdk, "minimum iOS", info["MinimumOSVersion"])


def binary(keys, name):
    require(keys.get(name), "Missing " + name)
    return base64.b64decode("".join(keys[name].split()), validate=True)


def profile_id(profile, team, bundle, shared):
    ent = profile["Entitlements"]
    require(profile["TeamIdentifier"] == [team] and
            ent["application-identifier"] == team + "." + bundle and
            not ent.get("get-task-allow") and not profile.get("ProvisionedDevices") and
            not profile.get("ProvisionsAllDevices") and ent.get("beta-reports-active"),
            "Expected matching App Store Connect profile for " + bundle)
    if shared:
        require(GROUP in ent.get("com.apple.security.application-groups", []),
                "Missing App Group in " + bundle)
    return profile["UUID"]


def export_options(team, profiles):
    return dict(method="app-store-connect", destination="upload", signingStyle="manual",
                teamID=team, signingCertificate="Apple Distribution", provisioningProfiles=profiles,
                manageAppVersionAndBuildNumber=False, testFlightInternalTestingOnly=True)


def read_project(path):
    return json.loads(run("/usr/bin/ruby", "-rjson", "-ryaml", "-e",
                          "puts JSON.dump(YAML.safe_load(File.read(ARGV.fetch(0))))", path, capture=True))


def signing_targets(project):
    targets = project["targets"]
    bundles = {"Orna": APP}
    if "OrnaShare" in targets:
        bundles["OrnaShare"] = SHARE
    tests = {"OrnaNativeTests": "bundle.unit-test"}
    if "OrnaUITests" in targets:
        tests["OrnaUITests"] = "bundle.ui-testing"
    require(set(targets) == set(bundles) | set(tests), "Unexpected native targets")
    actions = project["schemes"]["Orna"]["build"]["targets"]
    for name, kind in tests.items():
        require(targets[name]["type"] == kind and actions.get(name) == ["test"],
                "Expected a test-only target for " + name)
    for product in bundles:
        require(not any(dep.get("target") in tests for dep in targets[product].get("dependencies", [])),
                "A release product cannot depend on tests")
    return bundles


def configure(project, team, version, build, directory, keys, installed):
    targets = project["targets"]
    bundles = signing_targets(project)
    shared = "OrnaShare" in bundles
    profiles = {}
    for target, bundle in bundles.items():
        base = targets[target]["settings"]["base"]
        require(base["PRODUCT_BUNDLE_IDENTIFIER"] == bundle, "Unexpected bundle ID")
        if bundle == APP:
            require(base["MARKETING_VERSION"] == version, "Version differs from tag")
            require(int(build) >= int(base["CURRENT_PROJECT_VERSION"]), "Build number went backwards")
        path = directory / (target + ".mobileprovision")
        path.write_bytes(binary(keys, "IOS_PROFILE_BASE64" if bundle == APP else "IOS_SHARE_PROFILE_BASE64"))
        profile = plistlib.loads(run("security", "cms", "-D", "-i", path, capture=True))
        uuid = profile_id(profile, team, bundle, shared)
        require(re.fullmatch(r"[0-9a-fA-F-]{36}", uuid), "Invalid profile UUID")
        dest = Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles" / (uuid + ".mobileprovision")
        dest.parent.mkdir(parents=True, exist_ok=True)
        require(not dest.exists(), "Refusing to overwrite installed profile")
        installed.append(dest)
        shutil.copyfile(path, dest)
        profiles[bundle] = uuid
        base.update(CODE_SIGN_STYLE="Manual", DEVELOPMENT_TEAM=team,
                    CODE_SIGN_IDENTITY="Apple Distribution", PROVISIONING_PROFILE_SPECIFIER=uuid,
                    MARKETING_VERSION=version, CURRENT_PROJECT_VERSION=build)
    return profiles


def inspect_archive(archive, profiles, team, version, build):
    app = archive / "Products/Applications/Orna.app"
    run("codesign", "--verify", "--deep", "--strict", app)
    manifest = Path("App/PrivacyInfo.xcprivacy")
    if manifest.exists():
        require(plistlib.loads((app / manifest.name).read_bytes()) == plistlib.loads(manifest.read_bytes()),
                "App privacy manifest was not preserved")
    products = [app, *(app / "PlugIns").glob("*.appex")]
    require(len(products) == len(profiles), "Incorrect number of extensions")
    for product in products:
        info = plistlib.loads((product / "Info.plist").read_bytes())
        check_product(info)
        bundle = APP if product == app else SHARE
        require(bundle in profiles and info["CFBundleIdentifier"] == bundle and
                info["CFBundleVersion"] == build and info["CFBundleShortVersionString"] == version,
                "Incorrect version, build or identifier")
        ent = plistlib.loads(run("codesign", "-d", "--entitlements", "-", "--xml", product, capture=True))
        require(ent["application-identifier"] == team + "." + bundle, "Unexpected signing team")
        if SHARE in profiles:
            require(GROUP in ent.get("com.apple.security.application-groups", []),
                    "Missing signed App Group in " + bundle)


def distribute():
    os.umask(0o077)
    keys = {k: os.environ.pop(k, "") for k in PRIVATE}
    for name in PRIVATE[:-1]:
        require(keys[name], "Missing " + name)
    team, key, issuer = (os.environ[k] for k in ("IOS_TEAM_ID", "ASC_KEY_ID", "ASC_ISSUER_ID"))
    require(re.fullmatch("[A-Z0-9]{10}", team) and re.fullmatch("[A-Z0-9]{10}", key)
            and re.fullmatch("[0-9a-fA-F-]{36}", issuer), "Check Apple team, key and issuer IDs")
    version, build = os.environ["TAG"][5:], os.environ["BUILD"]
    os.chdir("release/ios")
    require(Path("Generated/OrnaReader/reader.js").is_file(), "Missing Reader")
    project = read_project("project.yml")
    with tempfile.TemporaryDirectory(dir=os.environ["RUNNER_TEMP"]) as tmp:
        directory = Path(tmp)
        installed = []
        keychain = directory / "testflight.keychain-db"
        try:
            profiles = configure(project, team, version, build, directory, keys, installed)
            Path("TestFlight.yml").write_text(json.dumps(project))
            run(Path(os.environ["RUNNER_TEMP"]) / "xcodegen/bin/xcodegen",
                "generate", "--spec", "TestFlight.yml")
            xcode = Path("Orna.xcodeproj")
            require(not any(token in (xcode / "project.pbxproj").read_text() for token in
                            ("PBXShellScriptBuildPhase", "PBXBuildRule", "XCRemoteSwiftPackageReference")),
                    "Refusing build scripts and external packages")
            require(all("ExecutionAction" not in p.read_text() for p in xcode.rglob("*.xcscheme")),
                    "Refusing scheme scripts")
            p12 = directory / "distribution.p12"
            p12.write_bytes(binary(keys, "IOS_DISTRIBUTION_P12_BASE64"))
            password = secrets.token_hex(24)
            run("security", "create-keychain", "-p", password, keychain)
            run("security", "set-keychain-settings", "-lut", "2700", keychain)
            run("security", "unlock-keychain", "-p", password, keychain)
            run("security", "import", p12, "-P", keys["IOS_DISTRIBUTION_PASSWORD"], "-t", "cert",
                "-f", "pkcs12", "-k", keychain, "-T", "/usr/bin/codesign")
            run("security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:",
                "-s", "-k", password, keychain)
            run("security", "list-keychains", "-d", "user", "-s", keychain)
            archive = directory / "Orna.xcarchive"
            run("xcodebuild", "-project", xcode, "-scheme", "Orna", "-configuration", "Release",
                "-destination", "generic/platform=iOS", "-archivePath", archive, "archive")
            inspect_archive(archive, profiles, team, version, build)
            options = directory / "ExportOptions.plist"
            options.write_bytes(plistlib.dumps(export_options(team, profiles)))
            private = directory / f"AuthKey_{key}.p8"
            private.write_bytes(binary(keys, "ASC_PRIVATE_KEY_BASE64"))
            run("xcodebuild", "-exportArchive", "-archivePath", archive, "-exportOptionsPlist", options,
                "-exportPath", directory / "export", "-authenticationKeyPath", private,
                "-authenticationKeyIssuerID", issuer, "-authenticationKeyID", key)
            print(f"Uploaded Orna {version} ({build}) for TestFlight internal testing. Check Apple processing.")
        finally:
            for profile in installed:
                profile.unlink(missing_ok=True)
            if keychain.exists():
                run("security", "delete-keychain", keychain)


if __name__ == "__main__":
    if sys.argv[1:] == ["--check-sdk"]:
        version = run("xcodebuild", "-version", capture=True).decode().strip()
        sdk = run("xcrun", "--sdk", "iphoneos", "--show-sdk-version", capture=True).decode().strip()
        print(version, "iPhoneOS SDK", sdk, sep="\n")
        check_toolchain(version.partition("\n")[0].removeprefix("Xcode "), sdk)
    elif len(sys.argv) == 3 and sys.argv[1] == "--check-bundle":
        app = Path(sys.argv[2])
        for product in (app, app / "PlugIns/OrnaShare.appex"):
            check_product(plistlib.loads((product / "Info.plist").read_bytes()))
    elif sys.argv[1:] == ["--check-targets"]:
        print("Signing targets:", ", ".join(signing_targets(read_project("release/ios/project.yml"))))
    else:
        require(len(sys.argv) == 1, "Invalid signing arguments")
        distribute()
