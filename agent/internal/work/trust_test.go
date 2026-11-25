package work

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/microsoft/go-mssqldb/msdsn"
)

// A customer's internal PKI: a CA, and a database server's certificate it issued for db.corp.example.
func internalPKI(t *testing.T) (*x509.CertPool, tls.Certificate) {
	t.Helper()
	caKey, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	ca := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Corp Internal CA"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
	}
	caDER, _ := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	caCert, _ := x509.ParseCertificate(caDER)
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	leaf := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "db.corp.example"}, DNSNames: []string{"db.corp.example"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	leafDER, _ := x509.CreateCertificate(rand.Reader, leaf, caCert, &key.PublicKey, caKey)
	roots := x509.NewCertPool()
	roots.AddCert(caCert)
	return roots, tls.Certificate{Certificate: [][]byte{leafDER}, PrivateKey: key}
}

func TestDatabaseRootsGoToConnectionsVerifiedInFull(t *testing.T) {
	roots, _ := internalPKI(t)
	own := x509.NewCertPool()
	verified, encryptedOnly, named := &tls.Config{}, &tls.Config{InsecureSkipVerify: true}, &tls.Config{RootCAs: own}
	trust(verified, roots)
	trust(encryptedOnly, roots)
	trust(named, roots)
	if verified.RootCAs != roots || encryptedOnly.RootCAs != nil || named.RootCAs != own {
		t.Fatal("only a connection verified in full that names no roots of its own takes the agent's")
	}

	p := newPostgres(roots)
	cfg, err := pgx.ParseConfig("postgres://db.corp.example:5432/erp?sslmode=verify-full")
	if err != nil {
		t.Fatal(err)
	}
	p.trusted(cfg)
	if cfg.TLSConfig == nil || cfg.TLSConfig.RootCAs != roots {
		t.Fatal("PostgreSQL verify-full trusts the internal PKI")
	}
	if mysqlTLS("db.corp.example", "verify-full", roots).RootCAs != roots || mysqlTLS("db.corp.example", "require", roots).RootCAs != nil {
		t.Fatal("MySQL verify-full trusts the internal PKI; require encrypts only")
	}
	ms, err := msdsn.Parse(sqlServerURL("db.corp.example", "", "reader", "erp", "verify-full"))
	if err != nil {
		t.Fatal(err)
	}
	trust(ms.TLSConfig, newSQLServer(roots).roots)
	if ms.TLSConfig == nil || ms.TLSConfig.RootCAs != roots {
		t.Fatal("SQL Server verify-full trusts the internal PKI")
	}
}

// A database server whose certificate the internal CA issued: verified in full with the agent's
// roots, it is accepted; with the host's own alone, refused.
func TestAnInternalPKIVerifiesOnlyWithItsRoots(t *testing.T) {
	roots, certificate := internalPKI(t)
	listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{certificate}})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			_ = conn.(*tls.Conn).Handshake()
			_ = conn.Close()
		}
	}()
	dial := func(config *tls.Config) error {
		conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", listener.Addr().String(), config)
		if err == nil {
			conn.Close()
		}
		return err
	}
	if err := dial(mysqlTLS("db.corp.example", "verify-full", roots)); err != nil {
		t.Fatalf("with the internal CA: %v", err)
	}
	if err := dial(mysqlTLS("db.corp.example", "verify-full", nil)); err == nil {
		t.Fatal("without it, the server's certificate is unknown and refused")
	}
}
