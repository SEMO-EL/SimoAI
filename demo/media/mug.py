import sand3d as s3d


def mug():
    cup_placed = s3d.at(cup(), x=2.3, y=-1.7)
    return s3d.assembly("mug", cup_placed)


def cup(d=69.2, h=70.78, wall=4.3, floor=8, recess=5):
    body = s3d.revolve(
        "cup",
        s3d.poly(
            [
                (0, recess),
                (d / 2 - 10, recess),
                (d / 2 - 2, 0),
                (d / 2, 2),
                (d / 2, h - 1),
                (d / 2 - 1, h),
                (d / 2 - wall + 1, h),
                (d / 2 - wall, h - 1),
                (d / 2 - wall, floor),
                (0, floor),
            ]
        ),
    )
    s3d.material(body, "ceramic", color="#3f91c9")
    handle_placed = s3d.at(handle(), x=1.5, y=48.1, z=7)
    return s3d.group("cup_group", body, handle_placed)


def handle(w=12.5, d=35.4, h=57, t=8):
    path = s3d.spline(
        [
            (0, -d / 2, h - t / 2),
            (0, 0, h - t),
            (0, d / 2 - t / 2, h * 0.68),
            (0, d / 2 - t / 2, h * 0.38),
            (0, d / 2 - t, h * 0.18),
            (0, 0, t),
            (0, -d / 2, t / 2),
        ]
    )
    body = s3d.sweep("handle", s3d.ellipse(w=w, d=t), path=path)
    s3d.material(body, "ceramic", color="#3f91c9")
    return s3d.group("handle_group", body)
