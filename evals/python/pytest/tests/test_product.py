from shop.product import Product


def test_label_starts_with_the_name():
    product = Product("Pen", 2)

    assert product.label.startswith("Pen")
