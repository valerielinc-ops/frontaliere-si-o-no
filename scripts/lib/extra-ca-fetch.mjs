import tls from 'node:tls';
import { Agent, fetch as undiciFetch } from 'undici';

/**
 * Fetch for a host whose TLS server sends its leaf certificate WITHOUT the
 * intermediate that signed it.
 *
 * Browsers and curl rebuild the chain by following the leaf's "CA Issuers"
 * (AIA) link; Node and undici do not, so the handshake ends with
 * `UNABLE_TO_VERIFY_LEAF_SIGNATURE` ("fetch failed") from every runner, while
 * the same URL answers HTTP 200 in a browser. The fix is NOT to relax
 * verification: the missing PUBLIC intermediate is supplied as an additional
 * trust anchor for that one host, on top of Node's bundled roots. The
 * certificate is still verified against the hostname and up to a trusted
 * root, and every other host keeps using the stock global fetch.
 *
 * `extraCa` holds PEM intermediates; `trustedRoots` defaults to Node's bundled
 * roots and exists so a test can use its own throw-away root.
 */
export function createExtraCaFetch({
  extraCa = [],
  trustedRoots = tls.rootCertificates,
  fetchImpl = undiciFetch,
  AgentCtor = Agent,
} = {}) {
  let dispatcher = null;
  return function extraCaFetch(url, init = {}) {
    if (!dispatcher) {
      dispatcher = new AgentCtor({ connect: { ca: [...trustedRoots, ...extraCa] } });
    }
    return fetchImpl(url, { ...init, dispatcher });
  };
}

/**
 * Sectigo Public Server Authentication CA DV R36 (issued by Sectigo Public
 * Server Authentication Root R46, valid 2021-03-22 .. 2036-03-21). Published
 * by the CA at http://crt.sectigo.com/SectigoPublicServerAuthenticationCADVR36.crt;
 * SHA-256 8C:54:C3:34:B6:6B:A4:E4:26:77:2A:F4:A3:F9:13:6C:19:A1:AE:C7:29:FD:B2:8C:53:5C:07:A5:A4:EF:22:E0.
 * career.bellfoodgroup.com serves its leaf without it.
 */
export const SECTIGO_DV_R36_INTERMEDIATE_PEM = `-----BEGIN CERTIFICATE-----
MIIGTDCCBDSgAwIBAgIQOXpmzCdWNi4NqofKbqvjsTANBgkqhkiG9w0BAQwFADBf
MQswCQYDVQQGEwJHQjEYMBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTYwNAYDVQQD
Ey1TZWN0aWdvIFB1YmxpYyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gUm9vdCBSNDYw
HhcNMjEwMzIyMDAwMDAwWhcNMzYwMzIxMjM1OTU5WjBgMQswCQYDVQQGEwJHQjEY
MBYGA1UEChMPU2VjdGlnbyBMaW1pdGVkMTcwNQYDVQQDEy5TZWN0aWdvIFB1Ymxp
YyBTZXJ2ZXIgQXV0aGVudGljYXRpb24gQ0EgRFYgUjM2MIIBojANBgkqhkiG9w0B
AQEFAAOCAY8AMIIBigKCAYEAljZf2HIz7+SPUPQCQObZYcrxLTHYdf1ZtMRe7Yeq
RPSwygz16qJ9cAWtWNTcuICc++p8Dct7zNGxCpqmEtqifO7NvuB5dEVexXn9RFFH
12Hm+NtPRQgXIFjx6MSJcNWuVO3XGE57L1mHlcQYj+g4hny90aFh2SCZCDEVkAja
EMMfYPKuCjHuuF+bzHFb/9gV8P9+ekcHENF2nR1efGWSKwnfG5RawlkaQDpRtZTm
M64TIsv/r7cyFO4nSjs1jLdXYdz5q3a4L0NoabZfbdxVb+CUEHfB0bpulZQtH1Rv
38e/lIdP7OTTIlZh6OYL6NhxP8So0/sht/4J9mqIGxRFc0/pC8suja+wcIUna0HB
pXKfXTKpzgis+zmXDL06ASJf5E4A2/m+Hp6b84sfPAwQ766rI65mh50S0Di9E3Pn
2WcaJc+PILsBmYpgtmgWTR9eV9otfKRUBfzHUHcVgarub/XluEpRlTtZudU5xbFN
xx/DgMrXLUAPaI60fZ6wA+PTAgMBAAGjggGBMIIBfTAfBgNVHSMEGDAWgBRWc1hk
lfmSGrASKgRieaFAFYghSTAdBgNVHQ4EFgQUaMASFhgOr872h6YyV6NGUV3LBycw
DgYDVR0PAQH/BAQDAgGGMBIGA1UdEwEB/wQIMAYBAf8CAQAwHQYDVR0lBBYwFAYI
KwYBBQUHAwEGCCsGAQUFBwMCMBsGA1UdIAQUMBIwBgYEVR0gADAIBgZngQwBAgEw
VAYDVR0fBE0wSzBJoEegRYZDaHR0cDovL2NybC5zZWN0aWdvLmNvbS9TZWN0aWdv
UHVibGljU2VydmVyQXV0aGVudGljYXRpb25Sb290UjQ2LmNybDCBhAYIKwYBBQUH
AQEEeDB2ME8GCCsGAQUFBzAChkNodHRwOi8vY3J0LnNlY3RpZ28uY29tL1NlY3Rp
Z29QdWJsaWNTZXJ2ZXJBdXRoZW50aWNhdGlvblJvb3RSNDYucDdjMCMGCCsGAQUF
BzABhhdodHRwOi8vb2NzcC5zZWN0aWdvLmNvbTANBgkqhkiG9w0BAQwFAAOCAgEA
YtOC9Fy+TqECFw40IospI92kLGgoSZGPOSQXMBqmsGWZUQ7rux7cj1du6d9rD6C8
ze1B2eQjkrGkIL/OF1s7vSmgYVafsRoZd/IHUrkoQvX8FZwUsmPu7amgBfaY3g+d
q1x0jNGKb6I6Bzdl6LgMD9qxp+3i7GQOnd9J8LFSietY6Z4jUBzVoOoz8iAU84OF
h2HhAuiPw1ai0VnY38RTI+8kepGWVfGxfBWzwH9uIjeooIeaosVFvE8cmYUB4TSH
5dUyD0jHct2+8ceKEtIoFU/FfHq/mDaVnvcDCZXtIgitdMFQdMZaVehmObyhRdDD
4NQCs0gaI9AAgFj4L9QtkARzhQLNyRf87Kln+YU0lgCGr9HLg3rGO8q+Y4ppLsOd
unQZ6ZxPNGIfOApbPVf5hCe58EZwiWdHIMn9lPP6+F404y8NNugbQixBber+x536
WrZhFZLjEkhp7fFXf9r32rNPfb74X/U90Bdy4lzp3+X1ukh1BuMxA/EEhDoTOS3l
7ABvc7BYSQubQ2490OcdkIzUh3ZwDrakMVrbaTxUM2p24N6dB+ns2zptWCva6jzW
r8IWKIMxzxLPv5Kt3ePKcUdvkBU/smqujSczTzzSjIoR5QqQA6lN1ZRSnuHIWCvh
JEltkYnTAH41QJ6SAWO66GrrUESwN/cgZzL4JLEqz1Y=
-----END CERTIFICATE-----
`;

/**
 * SwissSign RSA TLS DV ICA 2026 - 1 (issued by SwissSign RSA TLS Root CA 2022 - 1, which is in Node's bundled
 * roots; valid 2026-06-10 .. 2029-06-10). Published by the CA at the "CA Issuers" URL of the site's own leaf,
 * http://aia.swisssign.ch/air-62113aef-2ac7-4d7d-8e6d-cc9f9abc550a;
 * SHA-256 D6:07:3F:EF:5D:14:3D:A3:CB:CC:A5:2F:68:6E:35:42:09:3F:5E:5F:1A:6A:8F:3A:6B:EB:F6:5D:CC:98:88:F4.
 * www.riveneuve.ch serves its leaf without it.
 */
export const SWISSSIGN_RSA_TLS_DV_ICA_2026_1_PEM = `-----BEGIN CERTIFICATE-----
MIIGijCCBHKgAwIBAgIUXOqO02SSlY1PV9POUNn8dDJquw0wDQYJKoZIhvcNAQEL
BQAwUTELMAkGA1UEBhMCQ0gxFTATBgNVBAoTDFN3aXNzU2lnbiBBRzErMCkGA1UE
AxMiU3dpc3NTaWduIFJTQSBUTFMgUm9vdCBDQSAyMDIyIC0gMTAeFw0yNjA2MTAw
ODE1NTJaFw0yOTA2MTAwODE1NTJaMFAxCzAJBgNVBAYTAkNIMRUwEwYDVQQKEwxT
d2lzc1NpZ24gQUcxKjAoBgNVBAMMIVN3aXNzU2lnbiBSU0EgVExTIERWIElDQSAy
MDI2IC0gMTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBAKtG2KFIvhEJ
rQualKU+xsJowt/nCKXcLxFqjCDcf2LaandGgkns0MvCi2qd5gzyhvTr1JWZQphS
ugU9YZ1brJCNna8Zb38l/w2vzse/ulkEF/SyXk8bgxhEb93YFe20aYs6q2O3Z4Ep
L3lwe15YzYzd+UGnHr8cju0e1WtEOGA1MbitdB9fhUQr+xnhOjD7QgQADya/8lPQ
shBAUgubp/2dUZrbEKeS9/cV8vtRFjtZIsMyvNFDRVG2TKXRwyRE0ih+omOxOSuz
Z00DCvkt0q14Qajhg4HAp1HhFgoItpZoQYh2Kwf9UBxjFedetMa/WF+a3b12vanT
2KQkTLmzYssRia6/nywhjwPBPil1WNsdvfS9um/xtOcS5gzTWqbe5/bNXdmnIAsG
ez4unjkLhlPCbD4CkhvGc+N8jL3JT4MAa5oMRLUeD6U+LZpHcIQWeLx8/eHQ6t9p
VXhS/STU6fORJ5PIX+5A/IxMXe/EGwK7vaIHzsb1yQ6J0Rw495FG2qaZp7Ny0RyJ
fOgQDt9D0ssahrH1lMgACznCiVSKWGMKGr1hqYv/GWAm10RcIhdnae7vOx60YhTP
1VR/xw0DXqqBcOXbqhdSTBzoSs3eSP2bXduNJLEX9l9lSY+x2HKTWNVe8NzuEbIT
6QUgm/s/pGybIwMmWNBxyRXDJcHil7XvAgMBAAGjggFZMIIBVTBcBggrBgEFBQcB
AQRQME4wTAYIKwYBBQUHMAKGQGh0dHA6Ly9haWEuc3dpc3NzaWduLmNoL2Fpci1h
ZWZmMzc0ZC0wZjdhLTRjNTUtYTAzNC0xNDQwMjkwY2ZhMzIwEgYDVR0TAQH/BAgw
BgEB/wIBADApBgNVHSAEIjAgMAgGBmeBDAECATAIBgYEAI96AQYwCgYIYIV0AVkC
AQEwUQYDVR0fBEowSDBGoESgQoZAaHR0cDovL2NybC5zd2lzc3NpZ24uY2gvY2Rw
LTk2NjFjMjlmLTkxMjEtNGY0Ni1hY2Q4LWVhZDRhMjJmNzE2MDATBgNVHSUEDDAK
BggrBgEFBQcDATAOBgNVHQ8BAf8EBAMCAQYwHQYDVR0OBBYEFMNixKM3RgGDiVOC
aHgPfXMdv3+VMB8GA1UdIwQYMBaAFG+OYouTQ7DhQPanw/3xD7gPFTilMA0GCSqG
SIb3DQEBCwUAA4ICAQAXWSIygyJnI4cbM1Y0mRyzrzsWDG9lVpFGidFQke+zB/9e
CrrqHTfwk8VNpCPecKGVQ0J6MlC/UDmwfx1jCHRmap4zlEJma24HWzUpPF3iAL5n
x0kx2Dwp5oe/xogzyY5gCK51dGfXg10Q9orq7cuDm7eIzXijtSoSpaN7WYcXBnEb
ncQtTVIk16B43O7mE9XJEPbdi2TxTqOzlaWvrPasqXWoyMtcC/CJdMA6Hqkaf8Zm
yvzdzpSKXJBLacZarvmxWN99X6Cp8V3T8NmwQdPd4wQX1uVLF3cHRHguDSn0shz/
FuhO87pHxRL6ZHpx4kiBw2UJf6Uv4gmLqfU1OTPa8P5z3m+JDTPax22L6JWotOiU
mSy20a9RRFMT5JT533yZpdF/GtvYqPQFZnc4pL1hm4O9uChFlnDqAaeUMxMtMX/G
vmKO19+xFtfTI+JcogsZaoOIIrYYgRqjylIFvdv3gTXICvnvwOIxLaaFNzAYvhiW
WSBc0jo5vkAhzavY3Dzibjo1NPOmhyHmnllbIy1q8ZURex0D47J7GpdIBHfMb0CS
3V0Fl6SfGCzfRocOjGnBVokIszGjoQ5gGDpJJvkjnc2IMXjdkXA7uLMEaYgzRa5+
kkCZBceKWV446pXkBVh+P71F6I7JiratOclCDpNvmizN09goc5BfjS0Md7pCgA==
-----END CERTIFICATE-----
`;
