import unittest

from shop.product import Product


class ProductTests(unittest.TestCase):
    def test_label_starts_with_the_name(self):
        product = Product("Pen", 2)

        self.assertTrue(product.label.startswith("Pen"))
