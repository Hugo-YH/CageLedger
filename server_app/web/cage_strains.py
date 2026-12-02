from http import HTTPStatus
from urllib.parse import parse_qs, urlparse

from server_app.domains.cages.strains import MAX_QUERY_LENGTH, cage_strain_lookup
from server_app.web import JsonResponse


def cage_strains_handler(handler, _params):
    if not handler.current_user():
        return JsonResponse({"error": "请先登录"}, HTTPStatus.UNAUTHORIZED)
    params = parse_qs(urlparse(handler.path).query)
    species = params.get("species", [""])[0].strip()
    query = params.get("q", [""])[0].strip()
    if len(query) > MAX_QUERY_LENGTH:
        return JsonResponse({"error": "品系检索内容过长"}, HTTPStatus.BAD_REQUEST)
    return JsonResponse(cage_strain_lookup(query, species))
