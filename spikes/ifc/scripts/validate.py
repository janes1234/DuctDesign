"""Independent check of an exported IFC with IfcOpenShell (the reference IFC library).
Usage: python validate.py file.ifc"""
import sys, ifcopenshell, ifcopenshell.validate, ifcopenshell.geom
import ifcopenshell.util.system as usys, ifcopenshell.util.element as uel

f = ifcopenshell.open(sys.argv[1])
log = ifcopenshell.validate.json_logger()
ifcopenshell.validate.validate(f, log, express_rules=True)
print(f"schema {f.schema}: {len(log.statements)} validation issues")
for s in log.statements[:15]: print("  ", s.get("message", s)[:200])

settings = ifcopenshell.geom.settings()
bad = 0
for el in f.by_type("IfcDistributionElement"):
    try: ifcopenshell.geom.create_shape(settings, el)
    except Exception as e: bad += 1; print("  geometry failed:", el, e)
print(f"geometry: {len(f.by_type('IfcDistributionElement')) - bad} ok, {bad} failed")

def walk(start):
    seen, todo = {start.id()}, [start]
    while todo:
        el = todo.pop()
        for nxt in usys.get_connected_to(el) + usys.get_connected_from(el):
            if nxt.id() not in seen: seen.add(nxt.id()); todo.append(nxt)
    return seen
ahu = f.by_type("IfcUnitaryEquipment")[0]
reach = walk(ahu)
terms = f.by_type("IfcAirTerminal")
print(f"connectivity: {len(reach)} elements reachable from AHU; diffusers reached {sum(t.id() in reach for t in terms)}/{len(terms)}")
print("diffuser flow:", [round(uel.get_pset(t, 'Pset_AirTerminalOccurrence')['AirFlowRate'] * 1000) for t in terms], "L/s")
sys_ = f.by_type("IfcDistributionSystem")[0]
print("system:", sys_.Name, sys_.PredefinedType, "members:", len(usys.get_system_elements(sys_)))
