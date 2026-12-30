import sand3d as s3d


def table():
    top = s3d.at(tabletop(), x=18.07, y=17.9, z=512.2)
    frame = s3d.at(apron(), x=18.07, y=17.9, z=423)
    leg = s3d.at(corner_leg(), x=-213, y=-172, z=0)
    twin = s3d.transform(s3d.copy(leg), mirror="x", x=36.14)
    back = s3d.at(rear_leg(), x=-213, y=208, z=0)
    back_twin = s3d.transform(s3d.copy(back), mirror="x", x=36.14)
    return s3d.assembly("table", top, frame, leg, twin, back, back_twin)


def tabletop(w=600, d=462.9, h=37, bevel=12):
    slab = s3d.box("slab", w=w, d=d, h=h)
    slab = s3d.chamfer(slab, d=bevel, edges="top")
    s3d.material(slab, "oak", color="#c99c6c")
    return s3d.group("tabletop", slab)


def apron(w=512, d=384, h=90, t=17):
    frame = s3d.extrude("frame", s3d.rect(w=w, d=d), h=h)
    frame = s3d.pocket(frame, s3d.rect(w=w - 2 * t, d=d - 2 * t), on=frame.face("top"))
    s3d.material(frame, "oak", color="#c99c6c")
    return s3d.group("apron", frame)


def corner_leg(w=62, d=62, h=516, foot=30, shift=12):
    leg = s3d.loft(
        "leg",
        s3d.station(z=0, w=foot, d=foot, x=-shift, y=-shift, n=20),
        s3d.station(z=h, w=w, d=d, x=shift, y=shift, n=20),
    )
    s3d.material(leg, "oak", color="#c99c6c")
    return s3d.group("corner_leg", leg)


def rear_leg(w=62, d=62, h=516, foot=30, shift=12):
    leg = s3d.loft(
        "leg",
        s3d.station(z=0, w=foot, d=foot, x=-shift, y=shift, n=20),
        s3d.station(z=h, w=w, d=d, x=shift, y=-shift, n=20),
    )
    s3d.material(leg, "oak", color="#c99c6c")
    return s3d.group("rear_leg", leg)
