"""The Python reference broker (backend/): the webhook needs its signing secret, a pack grants only
its own size, the caller's address comes from the socket unless a proxy is configured, request
bodies are capped, and sign-out revokes the token. Offline."""

from __future__ import annotations

import types

import pytest

from backend.accounts import InMemoryAccountStore, SqliteAccountStore
from backend.billing import PACKS, Billing, StripeClient
from backend.broker import MAX_BODY_BYTES, _client_ip, create_app
from backend.metering import INTERVIEW_SECONDS, InMemoryStore, Meter


class FakeStripe:
    def __init__(self, secret="whsec_test", event=None):
        self.webhook_secret = secret
        self.event = event or {}
        self.verified = 0

    def create_checkout_session(self, **params):
        return {"url": "https://checkout.test/s", "id": "cs_1"}

    def construct_event(self, payload, sig_header):
        self.verified += 1
        return self.event


def _billing(client, meter=None):
    meter = meter or Meter(InMemoryStore())
    return Billing(client, meter, {"pass30": "price_p30"}, success_url="http://app/ok",
                   cancel_url="http://app/no", pack_prices={"pack_1": "price_k1"}), meter


def _paid_pack(pack, seconds, sid="cs_1", user="u1"):
    return {"type": "checkout.session.completed", "data": {"object": {
        "id": sid, "mode": "payment", "payment_status": "paid", "client_reference_id": user,
        "metadata": {"kind": "credit_pack", "pack": pack, "seconds": seconds}}}}


def _granted(meter, user="u1"):
    added = []
    real = meter.store.add_credit_seconds
    meter.store.add_credit_seconds = lambda u, s: (added.append((u, s)), real(u, s))[1]
    return added


# --- Stripe webhook secret -------------------------------------------------------------------

def test_stripe_client_refuses_to_verify_with_an_empty_secret():
    client = StripeClient.__new__(StripeClient)
    called = []
    client._stripe = types.SimpleNamespace(Webhook=types.SimpleNamespace(
        construct_event=lambda *a: called.append(a)))
    client.webhook_secret = ""
    with pytest.raises(ValueError):
        client.construct_event(b'{"type":"checkout.session.completed"}', "t=1,v1=x")
    assert not called                       # never "verified" against an empty key


def test_webhook_without_a_secret_grants_nothing():
    fake = FakeStripe(secret="", event=_paid_pack("pack_1", 1200))
    billing, meter = _billing(fake)
    added = _granted(meter)
    app = create_app(meter=meter, billing=billing)
    r = app.test_client().post("/billing/webhook", data=b"{}", headers={"Stripe-Signature": "t=1,v1=x"})
    assert r.status_code == 503
    assert fake.verified == 0 and added == []


def test_webhook_with_a_secret_still_works():
    fake = FakeStripe(event=_paid_pack("pack_1", 1200))
    billing, meter = _billing(fake)
    app = create_app(meter=meter, billing=billing)
    r = app.test_client().post("/billing/webhook", data=b"{}", headers={"Stripe-Signature": "t=1,v1=x"})
    assert r.status_code == 200 and fake.verified == 1


# --- packs grant their own size only ---------------------------------------------------------

def test_an_unknown_pack_id_grants_nothing_whatever_its_metadata_says():
    billing, meter = _billing(FakeStripe())
    added = _granted(meter)
    billing.apply_event(_paid_pack("pack_999", 10_000_000))
    billing.apply_event(_paid_pack(None, 10_000_000, sid="cs_2"))
    assert added == []


def test_a_known_pack_grants_its_own_size_not_the_metadata_seconds():
    billing, meter = _billing(FakeStripe())
    added = _granted(meter)
    billing.apply_event(_paid_pack("pack_1", 10_000_000))
    assert added == [("u1", PACKS["pack_1"] * INTERVIEW_SECONDS)]


# --- the caller's address --------------------------------------------------------------------

def _req(remote="10.0.0.9", xff=None):
    return types.SimpleNamespace(remote_addr=remote,
                                 headers={"X-Forwarded-For": xff} if xff is not None else {})


def test_forwarded_for_is_ignored_unless_a_proxy_is_configured(monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY_HOPS", raising=False)
    monkeypatch.setenv("RENDER", "1")                        # being on Render alone trusts nothing
    assert _client_ip(_req(xff="1.2.3.4")) == "10.0.0.9"


def test_with_one_proxy_only_the_entry_it_wrote_counts(monkeypatch):
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", "1")
    # The caller sent "1.2.3.4"; the proxy appended the real address.
    assert _client_ip(_req(xff="1.2.3.4, 203.0.113.7")) == "203.0.113.7"
    assert _client_ip(_req(xff="203.0.113.7")) == "203.0.113.7"
    assert _client_ip(_req(xff="")) == "10.0.0.9"


def test_registration_limit_cannot_be_dodged_with_a_forged_header(monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY_HOPS", raising=False)
    monkeypatch.setattr("backend.broker.REGISTER_PER_IP_PER_DAY", 2)
    c = create_app(meter=Meter(InMemoryStore()), accounts=InMemoryAccountStore()).test_client()
    codes = [c.post("/account/register", headers={"X-Forwarded-For": f"9.9.9.{i}"}).status_code
             for i in range(4)]
    assert codes == [200, 200, 429, 429]


# --- body size -------------------------------------------------------------------------------

def test_request_bodies_are_capped():
    app = create_app(meter=Meter(InMemoryStore()), accounts=InMemoryAccountStore())
    assert app.config["MAX_CONTENT_LENGTH"] == MAX_BODY_BYTES
    r = app.test_client().post("/account/signup", data=b"x" * (MAX_BODY_BYTES + 1),
                               headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_billing_webhook_needs_a_length(monkeypatch):
    fake = FakeStripe(event=_paid_pack("pack_1", 1200))
    billing, meter = _billing(fake)
    c = create_app(meter=meter, billing=billing).test_client()
    r = c.post("/billing/webhook", data=b"{}", headers={"Stripe-Signature": "x",
                                                         "Transfer-Encoding": "chunked"})
    assert r.status_code in (411, 413) and fake.verified == 0


# --- sign-out --------------------------------------------------------------------------------

@pytest.mark.parametrize("kind", ["memory", "sqlite"])
def test_revoke_makes_the_token_useless(kind, tmp_path):
    accounts = InMemoryAccountStore() if kind == "memory" else SqliteAccountStore(str(tmp_path / "a.db"))
    c = create_app(meter=Meter(InMemoryStore()), accounts=accounts).test_client()
    tok = c.post("/account/register").get_json()["token"]
    assert accounts.resolve(tok)
    r = c.post("/account/revoke", headers={"Authorization": f"Bearer {tok}"})
    assert r.status_code == 200 and r.get_json() == {"ok": True, "revoked": True}
    assert accounts.resolve(tok) is None
    again = c.post("/account/revoke", headers={"Authorization": f"Bearer {tok}"})
    assert again.status_code == 200 and again.get_json()["revoked"] is False
    assert c.post("/account/revoke").get_json()["revoked"] is False
