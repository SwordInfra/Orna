import Foundation

extension ModelTests {
    static func firstAccess() async {
        let fixture = Fixture()
        MobileService.fixture = fixture
        Vault.saved = nil
        var now = Date()
        let model = MobileModel(clock: { now })
        let offer = SyncOffer(trialActive: true, resetVersion: 3, settingsUpdatedAt: 42)
        let address = "reader@example.test"
        await model.start()
        await model.loadAdmission()
        check(model.admissionMode == .waitlist && model.accountStep == .login, "invitation mode")
        model.showAccount(.sync(offer))
        await model.enableCloudSync()
        check(fixture.actions.isEmpty, "a client-created offer is never enough")
        model.showAccount(.apply)
        fixture.registrationError = "verification_failed"
        await model.apply(email: address, proof: "expired")
        check(model.accountStep == .apply && model.errorMessage != nil, "failed challenge stays on form")
        fixture.registrationError = nil
        await model.apply(email: address, proof: "test")
        check(model.accountStep == .submitted(existingAccount: false) && model.accountEmail == address, "application without login")
        model.showAccount(.register)
        await model.register(name: "Demo", email: address, password: "test fixture", proof: "test")
        check(model.accountStep == .verify && fixture.actions.isEmpty && Vault.saved == nil, "signup waits for verification")
        await model.resendVerification()
        check(fixture.verificationSent == 2, "explicit resend")
        fixture.loginError = "email_not_verified"
        await model.activateOrna()
        check(model.accountStep == .verify && model.errorMessage != nil, "cannot activate an unverified account")
        fixture.loginError = "sync_mode_inactive"
        fixture.offer = offer
        await model.activateOrna()
        check(model.accountStep == .sync(offer) && Vault.saved == nil, "activation does not imply upload consent")
        model.showAccount(.login)
        await model.enableCloudSync()
        check(fixture.actions == [.activate, .activate] && model.accountEmail.isEmpty, "declining clears the pending offer")
        await model.signIn(email: address, password: "test fixture")
        check(model.accountStep == .sync(offer) && fixture.actions.last == .login, "returning users see the live offer")
        fixture.loginError = nil
        await model.enableCloudSync()
        check(fixture.actions.last == .enableSync(offer) && model.accountEmail.isEmpty, "consent includes both versions")
        check(model.user != nil && Vault.saved != nil, "normal signed-in shelf follows consent")
        await model.signOut()

        fixture.mode = .open
        await model.loadAdmission()
        model.showAccount(.apply)
        check(model.accountStep == .register, "open admission skips applications")
        fixture.registrationError = "registration_unavailable"
        await model.register(name: "Demo", email: address, password: "test fixture", proof: "test")
        check(model.accountStep == .register && model.accountEmail.isEmpty && model.errorMessage != nil, "sign-up failure cannot offer resend")
        fixture.registrationError = "email_unavailable"
        await model.register(name: "Demo", email: address, password: "test fixture", proof: "test")
        check(model.accountStep == .verify && model.errorMessage != nil, "an interrupted verification email can be resent")
        now.addTimeInterval(590)
        fixture.loginError = "email_not_verified"
        await model.activateOrna()
        now.addTimeInterval(11)
        let count = fixture.actions.count
        await model.activateOrna()
        check(fixture.actions.count == count && model.accountStep == .login && model.accountEmail.isEmpty, "expired continuation cannot submit")
        fixture.mode = .waitlist
        await model.loadAdmission()
        fixture.loginError = "orna_activation_required"
        await model.signIn(email: address, password: "test fixture")
        check(model.accountStep == .activate, "existing verified account must explicitly activate")
        fixture.loginError = "orna_invitation_pending"
        await model.activateOrna()
        check(model.accountStep == .submitted(existingAccount: true) && model.user == nil, "awaiting invitation never opens a shelf")
        fixture.registrationError = nil
        for email in [address, "other@example.test"] {
            model.showAccount(.login)
            fixture.loginError = "orna_activation_required"
            await model.signIn(email: address, password: "test fixture")
            if email == address {
                fixture.loginError = "orna_invitation_required"
                await model.activateOrna()
            } else {
                model.showAccount(.apply)
            }
            check(model.accountStep == .apply && model.accountEmail == address, "apply with the verified address")
            await model.apply(email: email, proof: "test")
            check(model.accountStep == .submitted(existingAccount: email == address), "only the verified applicant should skip registration")
        }
        for denial in ["orna_invitation_expired", "orna_invitation_revoked"] {
            model.showAccount(.login)
            fixture.loginError = "orna_activation_required"
            await model.signIn(email: address, password: "test fixture")
            fixture.loginError = denial
            await model.activateOrna()
            check(model.accountStep == .login && model.accountEmail.isEmpty, "expired and revoked invitations cannot be re-queued")
            check(model.errorMessage == ServiceError(denial).message, "explain the next step to the account owner")
        }
        model.showAccount(.apply)
        fixture.registrationError = nil
        fixture.onApplication = { await model.signOut() }
        await model.apply(email: address, proof: "test")
        check(model.accountStep == .login && model.accountEmail.isEmpty, "late application cannot restore an abandoned flow")
        fixture.onApplication = nil
    }
}
