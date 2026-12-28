import os
import stat
import sys
import zipfile

MODEL_FOLDER = "vosk-model-small-en-us-0.15"
MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024
MAX_FILES = 5000


def main():
    if len(sys.argv) != 3:
        raise ValueError("Invalid model extraction arguments.")

    archive_path = os.path.abspath(sys.argv[1])
    destination = os.path.abspath(sys.argv[2])
    temporary = destination + f".{os.getpid()}.extracting"
    if os.path.exists(destination) or os.path.exists(temporary):
        raise FileExistsError("A model install already exists or needs manual cleanup.")

    os.makedirs(os.path.dirname(destination), exist_ok=True)
    os.mkdir(temporary)
    try:
        with zipfile.ZipFile(archive_path) as archive:
            members = archive.infolist()
            if len(members) > MAX_FILES:
                raise ValueError("The model archive contains too many files.")

            total_size = 0
            for member in members:
                name = member.filename.replace("\\", "/")
                parts = name.split("/")
                if (
                    not name.startswith(MODEL_FOLDER + "/")
                    or name.startswith("/")
                    or any(part in ("", ".", "..") or ":" in part for part in parts[:-1])
                ):
                    raise ValueError("The model archive contains an unsafe path.")
                mode = member.external_attr >> 16
                if stat.S_ISLNK(mode):
                    raise ValueError("The model archive contains a symbolic link.")
                total_size += member.file_size
                if total_size > MAX_UNCOMPRESSED_BYTES:
                    raise ValueError("The model archive is larger than the allowed limit.")

            archive.extractall(temporary, members)

        model_source = os.path.join(temporary, MODEL_FOLDER)
        if not os.path.isfile(os.path.join(model_source, "am", "final.mdl")):
            raise ValueError("The archive does not contain a valid Vosk model.")
        os.replace(model_source, destination)
        os.rmdir(temporary)
        print("Offline voice model installed.")
    except Exception:
        if os.path.isdir(temporary) and not os.listdir(temporary):
            os.rmdir(temporary)
        raise


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
