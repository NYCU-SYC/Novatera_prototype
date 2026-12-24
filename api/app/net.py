"""Network checks shared by the routers."""
import ipaddress
import socket
from urllib.parse import urlparse


def vlm_is_local(url: str) -> bool:
    """True only when every address the model's host resolves to is on this machine or the private network.

    Camera pictures are sent to the vision model. This is what keeps a mistyped or malicious address
    from sending them out of the building.
    """
    host = urlparse(url).hostname
    if not host:
        return False
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not (ip.is_loopback or ip.is_private or ip.is_link_local):
            return False
    return bool(infos)


def is_local_peer(host: str | None) -> bool:
    """Whether a request came from this machine or the private network, going by the address it arrived from."""
    try:
        ip = ipaddress.ip_address(host or "")
    except ValueError:
        return False
    return ip.is_loopback or ip.is_private or ip.is_link_local
