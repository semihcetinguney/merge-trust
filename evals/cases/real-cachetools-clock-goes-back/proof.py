from cachetools import TTLCache


def test_items_expire_in_the_order_they_were_set():
    now = [100]
    cache = TTLCache(maxsize=10, ttl=10, timer=lambda: now[0])
    cache["first"] = 1
    now[0] = 50
    cache["second"] = 2

    now[0] = 70
    cache.expire()

    # The second item may not expire before the first one.
    assert ("second" in cache) == ("first" in cache)
