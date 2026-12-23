from app.core.security import get_password_hash, verify_password

# Made by passlib 1.7.4 + bcrypt 4.0.1 (before the switch) from a 104-byte password.
PASSLIB_HASH = "$2b$12$X9.pX9RoKjX/ZRlZliaTtu.82lp/zFuxrpo7DIzo85b.w/fVTUuBS"
LONG = "correct horse" * 8


def test_hashes_made_by_passlib_still_verify():
    assert verify_password(LONG, PASSLIB_HASH)
    assert not verify_password("correct horse", PASSLIB_HASH)


def test_new_hashes_verify_and_long_passwords_do_not_raise():
    hashed = get_password_hash(LONG)
    assert verify_password(LONG, hashed)
    assert not verify_password("wrong", hashed)


def test_a_value_that_is_not_a_bcrypt_hash_is_a_failed_login():
    assert not verify_password("anything", "not-a-hash")
