#!/usr/bin/env python3
"""Verify the production RSA private key against the pinned public identity.

No publication, output artifacts, or private-key material on disk.
"""
import os
import sys

from crx_package import openssl, pinned_identity


def main():
    secret = os.environ.pop('ORNA_CRX_SIGNING_KEY', '')
    if not secret:
        raise ValueError('Production signing secret is missing')
    pinned = pinned_identity()
    key = secret.encode()
    openssl('rsa', '-check', '-noout', data=key)
    if openssl('rsa', '-pubout', '-outform', 'DER', data=key) != pinned:
        raise ValueError('Signing identity mismatch')
    print('Signing identity verified')


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never include the key or subprocess diagnostics in the public log.
        print('Production signing identity verification failed', file=sys.stderr)
        sys.exit(1)
