import os
import plistlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check
import distribute as signing


class Gate(unittest.TestCase):
    def setUp(self):
        self.checks = [dict(name=name, conclusion="success", app=dict(slug="github-actions"))
                       for name in ("validate", "validate", "reader", "simulator")]
        self.pr = dict(merged_at="now", base=dict(ref="main"), merge_commit_sha="release",
                       head=dict(ref="release/ios-1.0.1", sha="pr", repo=dict(full_name=check.REPO)))
        self.runs = [dict(path=f".github/workflows/{name}.yml", event=event, head_sha="pr",
                          conclusion="success") for name, event in
                     (("ios", "pull_request"), ("validate", "pull_request"), ("validate", "push"))]
        self.responses = {
            "releases/tags/ios-v1.0.1": dict(draft=False, prerelease=True, target_commitish="release"),
            "git/ref/tags/ios-v1.0.1": dict(object=dict(type="commit", sha="release")),
            "compare/release...main?per_page=1": dict(status="ahead"),
            "commits/release/pulls": [self.pr],
            "git/commits/release": dict(tree=dict(sha="same")),
            "git/commits/pr": dict(tree=dict(sha="same")),
            "commits/pr/check-runs?filter=latest&per_page=100": dict(total_count=4, check_runs=self.checks),
            "actions/runs?head_sha=pr&per_page=100": dict(workflow_runs=self.runs),
        }

    def verify(self, tag="ios-v1.0.1", build="2"):
        with patch.object(check, "api", side_effect=self.responses.__getitem__):
            return check.verify(tag, build, "main")

    def test_verified_release(self):
        self.assertEqual(self.verify(), "release")
        for tag, build in (("main", "2"), ("ios-v1.0.1", "2x"), ("ios-v1.0.1", "0")):
            with self.assertRaises(ValueError):
                self.verify(tag, build)

    def test_untrusted_revision(self):
        for target, key, value in (
            (self.responses["git/commits/release"]["tree"], "sha", "untested"),
            (self.responses["compare/release...main?per_page=1"], "status", "diverged"),
            (self.pr, "merged_at", None), (self.pr["head"]["repo"], "full_name", "fork"),
            (self.responses["releases/tags/ios-v1.0.1"], "draft", True),
            (self.runs[0], "head_sha", "old"), (self.runs[2], "conclusion", "failure"),
        ):
            with patch.dict(target, {key: value}), self.assertRaises(ValueError):
                self.verify()

    def test_incomplete_ci(self):
        for result in (None, "cancelled", "failure", "skipped"):
            with patch.dict(self.checks[-1], conclusion=result), self.assertRaises(ValueError):
                self.verify()
        self.checks.pop()
        with self.assertRaises(ValueError):
            self.verify()


class Signing(unittest.TestCase):
    def test_toolchain_and_product_versions(self):
        for version in ("27", "27.0", "27.3.1", "28.1"):
            signing.check_toolchain(version, version)
        for bad in ("", "26.6", "26.5", "27beta", "27.1x", "27.", "bad"):
            with self.assertRaises(ValueError):
                signing.check_toolchain(bad, "27.0")
            with self.assertRaises(ValueError):
                signing.check_toolchain("27.0", bad)
        for sdk, minimum in (("iphoneos26.5", "17.0"), ("iphonesimulator27.0", "17.0"),
                             ("iphoneos27.0", "18.0"), ("", "17.0")):
            with self.assertRaises(ValueError):
                signing.check_product(dict(DTSDKName=sdk, MinimumOSVersion=minimum))

    def test_only_products_are_signed(self):
        targets = {"Orna": {}, "OrnaNativeTests": {"type": "bundle.unit-test"}}
        actions = {"Orna": "all", "OrnaNativeTests": ["test"]}
        project = {"targets": targets, "schemes": {"Orna": {"build": {"targets": actions}}}}
        self.assertEqual(signing.signing_targets(project), {"Orna": signing.APP})
        targets["OrnaShare"] = {}
        targets["Orna"]["dependencies"] = [{"target": "OrnaShare", "embed": True}]
        products = {"Orna": signing.APP, "OrnaShare": signing.SHARE}
        self.assertEqual(signing.signing_targets(project), products)
        targets["OrnaUITests"] = {"type": "bundle.ui-testing"}
        actions["OrnaUITests"] = ["test"]
        self.assertEqual(signing.signing_targets(project), products)
        for obj, key, value in (
            (targets, "UnknownTests", {"type": "bundle.ui-testing"}),
            (targets["OrnaUITests"], "type", "application"),
            (actions, "OrnaUITests", ["test", "archive"]),
            (targets["Orna"], "dependencies", [{"target": "OrnaUITests"}]),
            (targets["OrnaShare"], "dependencies", [{"target": "OrnaNativeTests"}]),
        ):
            with patch.dict(obj, {key: value}), self.assertRaises(ValueError):
                signing.signing_targets(project)

    def test_environment_not_configured(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaisesRegex(ValueError, "Missing IOS_"):
            signing.distribute()

    def test_app_and_extension_profiles(self):
        ent = {"application-identifier": "T." + signing.APP, "beta-reports-active": True}
        profile = dict(Entitlements=ent, TeamIdentifier=["T"], UUID="fixture")
        self.assertEqual(signing.profile_id(profile, "T", signing.APP, False), "fixture")
        with self.assertRaises(ValueError):
            signing.profile_id(profile, "T", signing.APP, True)
        ent["com.apple.security.application-groups"] = [signing.GROUP]
        with self.assertRaises(ValueError):
            signing.profile_id(profile, "T", signing.SHARE, True)
        ent["application-identifier"] = "T." + signing.SHARE
        self.assertEqual(signing.profile_id(profile, "T", signing.SHARE, True), "fixture")
        profile["ProvisionedDevices"] = ["phone"]
        with self.assertRaises(ValueError):
            signing.profile_id(profile, "T", signing.SHARE, True)

    def test_signed_entitlements_on_both_products(self):
        def codesign(*args, capture=False):
            if "--entitlements" not in args:
                return
            self.assertTrue(capture)
            if "--xml" not in args:
                return b"[Dict]"  # Human-readable output is not a plist.
            bundle = signing.SHARE if args[-1].suffix == ".appex" else signing.APP
            return plistlib.dumps({"application-identifier": "T." + bundle,
                                   "com.apple.security.application-groups": groups[bundle]})

        groups = {signing.APP: [signing.GROUP], signing.SHARE: [signing.GROUP]}
        with tempfile.TemporaryDirectory() as root, patch.object(signing, "run", side_effect=codesign):
            app = Path(root) / "Products/Applications/Orna.app"
            for bundle, path in ((signing.APP, app), (signing.SHARE, app / "PlugIns/OrnaShare.appex")):
                path.mkdir(parents=True)
                (path / "Info.plist").write_bytes(plistlib.dumps(dict(
                    DTSDKName="iphoneos27.1", MinimumOSVersion="17.0",
                    CFBundleIdentifier=bundle, CFBundleVersion="3", CFBundleShortVersionString="1.0.2")))
            profiles = {signing.APP: "app", signing.SHARE: "share"}
            signing.inspect_archive(Path(root), profiles, "T", "1.0.2", "3")
            for bundle in groups:
                with patch.dict(groups, {bundle: []}), self.assertRaisesRegex(ValueError, "App Group"):
                    signing.inspect_archive(Path(root), profiles, "T", "1.0.2", "3")

    def test_internal_only(self):
        profiles = {signing.APP: "app", signing.SHARE: "share"}
        options = signing.export_options("T", profiles)
        self.assertTrue(options["testFlightInternalTestingOnly"])
        self.assertFalse(options["manageAppVersionAndBuildNumber"])
        self.assertEqual(options["provisioningProfiles"], profiles)
        self.assertEqual(options["destination"], "upload")
