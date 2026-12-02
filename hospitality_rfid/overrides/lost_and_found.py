"""hospitality_core names its controller `LostAndFoundItem`, but Frappe looks up
`LostandFoundItem` ("Lost and Found Item" with spaces removed), so every load of the
DocType fails with ImportError. Expose the core class under the expected name."""

from hospitality_core.hospitality_core.doctype.lost_and_found_item.lost_and_found_item import LostAndFoundItem


class LostandFoundItem(LostAndFoundItem):
	pass
