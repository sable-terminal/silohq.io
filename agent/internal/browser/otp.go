package browser

// One-time codes (D327, limit 4): a browser login may carry an authenticator's secret, sealed to
// this agent with the password, as its base32 seed or the otpauth:// URI an authenticator is set up
// from (its algorithm, digits and period with it). The code a step types is worked out when it asks
// (TOTP, RFC 6238: an HMAC of the 30-second step, truncated as RFC 4226 says), from the secret's
// own pages; the seed is read as text and the decoded key wiped after. Those copies, and the one
// crypto/hmac keeps while it works, are in Go's heap for the moment of the code.

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base32"
	"encoding/binary"
	"hash"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type totp struct {
	key    []byte
	alg    func() hash.Hash
	digits int
	period int64
}

// parseOTP reads an authenticator's secret: a base32 seed, or an otpauth://totp/ URI.
func parseOTP(raw []byte) (*totp, bool) {
	t := &totp{alg: sha1.New, digits: 6, period: 30}
	seed := strings.TrimSpace(string(raw))
	if strings.HasPrefix(strings.ToLower(seed), "otpauth://") {
		u, err := url.Parse(seed)
		if err != nil || !strings.EqualFold(u.Host, "totp") {
			return nil, false
		}
		q := u.Query()
		seed = q.Get("secret")
		switch strings.ToUpper(q.Get("algorithm")) {
		case "", "SHA1":
		case "SHA256":
			t.alg = sha256.New
		case "SHA512":
			t.alg = sha512.New
		default:
			return nil, false
		}
		if d := q.Get("digits"); d != "" {
			n, err := strconv.Atoi(d)
			if err != nil || (n != 6 && n != 8) {
				return nil, false
			}
			t.digits = n
		}
		if p := q.Get("period"); p != "" {
			n, err := strconv.ParseInt(p, 10, 64)
			if err != nil || n < 15 || n > 300 {
				return nil, false
			}
			t.period = n
		}
	}
	seed = strings.ToUpper(strings.ReplaceAll(strings.ReplaceAll(seed, " ", ""), "-", ""))
	key, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.TrimRight(seed, "="))
	if err != nil || len(key) < 10 {
		return nil, false
	}
	t.key = key
	return t, true
}

// code is the one-time code at a moment.
func (t *totp) code(at time.Time) string {
	var counter [8]byte
	binary.BigEndian.PutUint64(counter[:], uint64(at.Unix()/t.period))
	mac := hmac.New(t.alg, t.key)
	mac.Write(counter[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 0x0f
	bin := binary.BigEndian.Uint32(sum[off:off+4]) & 0x7fffffff
	mod := uint32(1)
	for i := 0; i < t.digits; i++ {
		mod *= 10
	}
	s := strconv.FormatUint(uint64(bin%mod), 10)
	return strings.Repeat("0", t.digits-len(s)) + s
}

// oneTimeCode is the login's one-time code now, where it carries an authenticator's secret.
func (s *Session) oneTimeCode(at time.Time) (string, bool) {
	if s.login == nil || s.login.OTP == nil {
		return "", false
	}
	t, ok := parseOTP(s.login.OTP.Bytes())
	if !ok {
		return "", false
	}
	defer clear(t.key)
	return t.code(at), true
}
