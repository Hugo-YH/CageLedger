"""Resolve a grounded room headcount and present independent housing and ledger measures."""

import re
import unicodedata

from server_app.domains.billing.monthly_summary import FACILITY_LABELS

from .animal_question import (
    ANIMAL_SOURCES,
    SPECIES_TERMS,
    animal_source_choice,
    explicit_count_metric,
    explicit_person_role,
    is_subject_reference,
    mentioned_species,
    recognize_headcount,
)
from .intent import Scope

# A local room-only query must account for the entire utterance. A PI, project,
# strain, extra predicate or separate question belongs with the general planner.
_FRAMING = re.compile(
    r"麻烦(?:你)?|能不能|能否|可不可以|可以|帮我|帮忙|给我|请问|请|我想(?:知道|问问|看看|查下)?|"
    r"(?:统计|核对|对照|比较|汇总|查|看|算|说|报)(?:一[下眼查看算说报]|一下|下|看|查|算|说|报)|"
    r"给出|告诉我|说说|分别|各自|一并|顺便|盘点一下|盘一下|核一下"
)
_STOCK_WORDS = re.compile(
    r"根据|饲养间|动物房|动物间|房间|号房|房号|屋里|这里|这个|这间|手头|手上|名下|实际|目前|现在|当前|今天|今日|"
    r"总共有|一共|总共|总数|总量|数量|多少|几|在养|饲养|养着|养了|养(?=多少|几)|存栏|现有|还有|"
    r"实验动物|动物|只数|笼数|笼位|笼子|只|笼|个|头|里面|里头|图里|表里|表上|图上|上面|"
    r"记了|记的|记着|显示|登记|结余|上写的|对应|数据|数字|数目|来源|口径|各有|各|都|两边|两种|两个|两份|两套|"
    r"看|查|报|统计|对照|核对|对比|比对|对一对|能不能对上|能对上|一致|一样|对得上|出入|差别|差异|"
    r"是否|一不一样|对不对得上|差多少|差了多少|相差|差了|好像|分别给|列一下|还有|有没有|"
    r"究竟|到底|按|根据|用|从|和|跟|与|以及|及|是|上|的|内|里|中|着|有|呀|呢|吗|吧|房|室|号|啊|了|[\s？?！!，,。:：、]"
)
_STOCK = re.compile(r"在养|饲养|养着|养了|养(?=多少|几)|存栏|现有|(?:还?有|共|多少|几)\s*(?:几|多少)?\s*(?:只|笼)")
_NUMBER = re.compile(r"多少|几[只笼]|只数|笼数|数量|总数|总量")
_MISSING_NOTE = re.compile(
    r"(?:[，,。]\s*)?(?:如果|若)?(?:有|遇到)?(?:没填|未填|漏填|未登记|缺失|缺项|待核实)"
    r"(?:的)?(?:数据|记录|数量|只数|笼数|部分)?(?:的)?(?:也|就|请|要|记得|一并|顺便)*"
    r"(?:说明|注明|标明|标注|说一下|说下|提一下|提下|告诉我)(?:一下|出来|一下子)?"
)
_SUBJECT = re.compile(
    r"^(?:(?P<role>项目负责人|实验负责人|pi)\s*)?(?P<person>[\u3400-\u9fff]{2,5}?)(?:的)?"
    r"(?P<suffix>(?:教授|老师)(?:的)?(?:课题组|研究组|组|团队)?|课题组|研究组|团队|组)"
)
_ROLE_NAME = re.compile(
    r"^(?P<role>项目负责人|实验负责人|pi)\s*(?P<person>[\u3400-\u9fff]{2,5}?)(?=的|手头|手上|目前|现在|在养|饲养|养了|养着|现有|还有|存栏|有几|有多少|[，,\s])"
)


def _verified_room_words(text, grounding):
    if not grounding.room_id or not grounding.room.name:
        return text
    name = unicodedata.normalize("NFKC", grounding.room.name).casefold()
    aliases = {name, *(m[0] for expr in (r"[a-z0-9]+(?:[-.][a-z0-9]+)*$", r"[0-9]+$") if (m := re.search(expr, name)))}
    for alias in sorted(aliases, key=len, reverse=True):
        if alias in text:
            text = text.replace(alias, " ", 1)
            break
    facility = FACILITY_LABELS.get(grounding.room.facility)
    return text.replace(facility, "") if facility else text


def room_headcount_scope(question, grounding, today):
    if not grounding:
        return None
    text = unicodedata.normalize("NFKC", question).casefold()
    source, parallel = animal_source_choice(text)
    comparing = parallel and re.search(r"一致|一样|对得上|对上|出入|差别|差异", text)
    if not (comparing or _NUMBER.search(text) and (_STOCK.search(text) or parallel or source)):
        return None
    periods = grounding.periods
    if len(periods) > 1 or (periods and (periods[0].bound or periods[0].start != periods[0].end)):
        return None
    day = periods[0].start if periods else today
    if day > today or (day != today and (source == "cage_map" or parallel)):
        return None
    species = mentioned_species(text)
    if len(species) > 1:
        return None
    if periods:
        text = text.replace(periods[0].text, "", 1)
    text = _FRAMING.sub("", _MISSING_NOTE.sub("", _verified_room_words(text, grounding)))
    for terms in ANIMAL_SOURCES.values():
        for term in terms:
            text = text.replace(term, "")
    text = re.sub(r"^(?:\s|[，,]|按|根据|和|与|跟|从|用|在|当前|现在|今天|目前)+", "", text)
    person = ""
    if match := _SUBJECT.match(text) or _ROLE_NAME.match(text):
        person = match["person"]
        if is_subject_reference(person) or re.search(
            r"所有|哪个|这几|那几|几个|两个|三个|全部|每个|各个|各课题|和|与|跟|谁|其他", person
        ):
            return None
        text = text[match.end() :]
    if not (grounding.room_id or person):
        return None
    if not grounding.room_id and not parallel and recognize_headcount(question):
        return None  # The established simple person grammar also supports older clients.
    if _STOCK_WORDS.sub("", SPECIES_TERMS.sub("", text)):
        return None
    return Scope(
        "current_animals",
        person,
        person_role=explicit_person_role(question, person) if person else None,
        room_id=grounding.room_id,
        spoken_room_id=grounding.room_id if grounding.room.mentioned else None,
        species=next(iter(species), None),
        source="quantity_sheets" if day < today else source,
        compare_sources=parallel,
        ledger_period=day.isoformat() if day < today else None,
        count_metric=explicit_count_metric(question),
    )


def _subtotal(groups, field):
    values = [row[field] for row in groups if row[field] is not None]
    return sum(values) if values else None


def ledger_totals(groups):
    return {
        "recordedAnimals": _subtotal(groups, "recordedAnimals"),
        "recordedCages": _subtotal(groups, "recordedCages"),
        "missingCount": sum(g["missingCount"] for g in groups),
        "missingCageCount": sum(g["missingCageCount"] for g in groups),
    }


def _amount(value, unit, gaps):
    if value is None:
        return f"{unit}数待核实"
    return f"{'已核实 ' if gaps else ''}{value} {unit}"


def parallel_headcount(scope, subject, today, map_total, map_detail, ledger, missing_species):
    groups = ledger["summary"]["groups"]
    period = ledger["summary"]["period"]
    month = period.get("month")
    registered = period.get("recordedThrough")
    ledger_date = f"{month}，最近登记 {registered}" if registered else month or f"截至 {today.isoformat()}"
    totals = ledger_totals(groups)
    main_unit = "笼" if scope.count_metric == "cages" else "只"
    units = [main_unit]
    if scope.count_metric is None or (
        main_unit == "只" and (map_total["recordedAnimals"] is None or totals["recordedAnimals"] is None)
    ):
        units.append("笼" if main_unit == "只" else "只")
    missing = []
    if not map_total["activeCages"]:
        missing.append("笼位图未找到该范围的在用记录。")
    if not groups:
        missing.append("该范围没有可核对的数量统计表。")
    amounts = {"map": [], "ledger": []}
    for unit in units:
        cages = unit == "笼"
        map_gaps = 0 if cages else map_total["missingCages"]
        ledger_gaps = totals["missingCageCount" if cages else "missingCount"]
        amounts["map"].append(_amount(map_total["activeCages" if cages else "recordedAnimals"], unit, map_gaps))
        amounts["ledger"].append(_amount(totals["recordedCages" if cages else "recordedAnimals"], unit, ledger_gaps))
        if map_gaps:
            missing.append(f"笼位图有 {map_gaps} 个在用笼位未登记{unit}数。")
        if ledger_gaps:
            missing.append(f"数量统计表有 {ledger_gaps} 张表的{unit}数待核实。")
    map_text = "、".join(amounts["map"]) if map_total["activeCages"] else "未找到在用笼位"
    ledger_text = "、".join(amounts["ledger"]) if groups else "没有匹配的登记表"
    text = f"{subject}在养情况，笼位图（{today.isoformat()}）{map_text}，数量统计表（{ledger_date}）{ledger_text}。"
    if missing_species:
        missing.append(f"笼位图还有 {missing_species} 个在用笼位的物种待核实，未计入。")
    missing.extend(note for note in ledger["summary"].get("notes", ()) if "未计入" in note)
    text += "".join(note for note in missing if "未登记" in note or "待核实" in note or "未计入" in note)
    items = []
    for unit in units:
        cages = unit == "笼"
        items.extend(
            [
                {
                    "label": f"笼位图在养{unit}数",
                    "basis": "每个在用笼位按一笼去重统计。" if cages else "汇总在用笼位已登记的动物只数。",
                    "period": today.isoformat(),
                    "unit": unit,
                    "resultIndexes": [0],
                },
                {
                    "label": f"数量统计表结余{unit}数",
                    "basis": f"汇总各张数量统计表截至查询日期的登记结余{unit}数，逐表日期见明细。",
                    "period": ledger_date,
                    "unit": unit,
                    **({"resultIndexes": list(range(1, 1 + len(ledger["results"])))} if ledger["results"] else {}),
                },
            ]
        )
    if scope.compare_sources:
        for unit in units:
            cages = unit == "笼"
            a, b = (
                (map_total["activeCages"], totals["recordedCages"])
                if cages
                else (map_total["recordedAnimals"], totals["recordedAnimals"])
            )
            incomplete = totals["missingCageCount"] if cages else totals["missingCount"] or map_total["missingCages"]
            if (
                incomplete
                or a is None
                or b is None
                or missing_species
                or not map_total["activeCages"]
                or any("未计入" in note for note in missing)
            ):
                text += f"两边的{unit}数差额待核实。"
            else:
                text += f"两份记录的{unit}数" + (f"相差 {abs(a - b)} {unit}。" if a != b else "一致。")
    return {
        "answer": text,
        "results": [map_detail, *ledger["results"]],
        "evidence": {
            "basis": "笼位图反映当前占用，数量统计表反映最近保存月份的登记结余。两组数据分别核对。",
            "completeness": "partial" if missing else "complete",
            **({"missing": missing} if missing else {}),
            "detailMode": "collapsed",
            "items": items,
        },
        "followUps": [
            {"label": "只看笼位图", "action": {"source": "cage_map"}},
            {"label": "只看数量统计表", "action": {"source": "quantity_sheets"}},
        ],
    }
